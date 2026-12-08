import { open, readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const usage = `Usage: npm run check -- --join-file PATH [--name NAME] [--seconds 60] [--peers 1] [--channel chrome]
       npm run check -- --room-file PATH --session-file PATH [--prepare-session | --relay-file PATH]
Use a private JSON file containing {"url":"..."}. For repeat tests, use the
stable room invitation and your own saved browser sign-in.
Output is newline-delimited JSON. Exit 0 means the local browser sent audio and decoded the requested incoming streams.
`;

function numberInRange(value, min, max, flag) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`--${flag} must be an integer between ${min} and ${max}`);
  }
  return number;
}

function log(event, details = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...details }));
}

async function readRelayLease(path, seconds) {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || (info.mode & 0o077) || info.size > 4096) throw new Error("Unsafe relay file");
    const { iceServer, expiresAt } = JSON.parse(await file.readFile("utf8"));
    const { urls, username, credential } = iceServer;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() + (seconds + 35) * 1000 ||
        typeof urls !== "string" || !/^turns?:[^\s]+$/i.test(urls) ||
        typeof username !== "string" || !username || typeof credential !== "string" || !credential) {
      throw new Error("Invalid relay lease");
    }
    return { urls, username, credential };
  } finally {
    await file.close();
  }
}

function installAudioProbe({ meetingOrigin, relay }) {
  const connections = [];
  const capture = { attempts: 0, running: false };
  const OriginalPeerConnection = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends OriginalPeerConnection {
    constructor(config, ...rest) {
      super(relay && window.location.origin === meetingOrigin
        ? { ...config, iceServers: [relay], iceTransportPolicy: "relay" }
        : config, ...rest);
      const candidates = {};
      const iceErrors = new Set();
      this.addEventListener("icecandidate", ({ candidate }) => {
        if (!candidate || !["host", "srflx", "prflx", "relay"].includes(candidate.type)) return;
        const transport = ["udp", "tcp"].includes(candidate.protocol) ? candidate.protocol : "unknown";
        const key = `${candidate.type}/${transport}`;
        candidates[key] = (candidates[key] ?? 0) + 1;
      });
      this.addEventListener("icecandidateerror", ({ errorCode }) => {
        if (Number.isInteger(errorCode)) iceErrors.add(errorCode);
      });
      connections.push({ pc: this, candidates, iceErrors });
    }
  };

  const devices = navigator.mediaDevices;
  if (devices?.getUserMedia) {
    const originalCapture = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      if (!constraints?.audio || constraints.video) return originalCapture(constraints);
      capture.attempts += 1;
      const context = new AudioContext();
      const output = context.createMediaStreamDestination();
      await context.resume();
      capture.running = context.state === "running";

      function playCue() {
        const now = context.currentTime;
        for (const [offset, frequency] of [[0, 520], [0.36, 660]]) {
          const start = now + offset;
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0, start);
          gain.gain.linearRampToValueAtTime(0.06, start + 0.06);
          gain.gain.linearRampToValueAtTime(0, start + 0.25);
          oscillator.connect(gain).connect(output);
          oscillator.start(start);
          oscillator.stop(start + 0.25);
        }
      }

      const timer = setInterval(() => {
        if (output.stream.getAudioTracks().some((track) => track.readyState === "live")) {
          playCue();
        } else {
          clearInterval(timer);
          void context.close();
        }
      }, 15000);
      playCue();
      return output.stream;
    };
  }

  window.meetingAudioCheck = async () => {
    const live = connections.map((connection, index) => ({ ...connection, index }))
      .filter(({ pc }) => pc.connectionState !== "closed");
    const paths = await Promise.all(live.map(async ({ pc, index, candidates, iceErrors }) => {
      const report = await pc.getStats().catch(() => new Map());
      const rows = [...report.values()];
      const transport = rows.find((row) => row.selectedCandidatePairId);
      const pair = report.get(transport?.selectedCandidatePairId);
      const candidate = report.get(pair?.localCandidateId);
      const audio = rows.filter((row) => (row.kind ?? row.mediaType) === "audio" &&
        ["inbound-rtp", "outbound-rtp", "media-source"].includes(row.type));
      return {
        connection: index + 1,
        ice: pc.iceConnectionState,
        state: pc.connectionState,
        gathering: pc.iceGatheringState,
        signaling: pc.signalingState,
        hasLocalDescription: Boolean(pc.localDescription),
        hasRemoteDescription: Boolean(pc.remoteDescription),
        candidates: { ...candidates },
        iceErrors: [...iceErrors].sort((a, b) => a - b),
        candidate: candidate?.candidateType,
        protocol: candidate?.protocol,
        relayProtocol: candidate?.relayProtocol,
        audio: audio.map((row) => ({
          direction: row.type,
          packets: row.packetsReceived ?? row.packetsSent,
          energy: row.totalAudioEnergy,
        })),
      };
    }));
    return { capture: { ...capture }, paths };
  };
}

async function run() {
  let options;
  try {
    options = parseArgs({ options: {
      "join-file": { type: "string" },
      "room-file": { type: "string" },
      "session-file": { type: "string" },
      "prepare-session": { type: "boolean" },
      "relay-file": { type: "string" },
      name: { type: "string", default: "CLI audio check" },
      seconds: { type: "string", default: "60" },
      peers: { type: "string", default: "1" },
      channel: { type: "string" },
      help: { type: "boolean" },
    } }).values;
    if (options.help) {
      console.log(usage);
      return 0;
    }
    const oneTime = Boolean(options["join-file"]);
    const repeat = Boolean(options["room-file"] && options["session-file"]);
    if (oneTime === repeat || (oneTime && (options["room-file"] || options["session-file"])) ||
        (options["prepare-session"] && !repeat) || (options["relay-file"] && (!repeat || options["prepare-session"]))) {
      throw new Error("Invalid join mode");
    }
  } catch {
    console.error("Invalid arguments.\n" + usage);
    return 2;
  }

  let seconds, peers;
  try {
    seconds = numberInRange(options.seconds, 20, 600, "seconds");
    peers = numberInRange(options.peers, 1, 12, "peers");
  } catch (error) {
    console.error(error.message);
    return 2;
  }

  let url;
  try {
    const config = JSON.parse(await readFile(options["join-file"] || options["room-file"], "utf8"));
    url = new URL(config.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error();
  } catch {
    log("error", { stage: "join-file", reason: "Expected a readable JSON file with an HTTPS join URL" });
    return 2;
  }

  let browser;
  let relay;
  if (options["relay-file"]) {
    try {
      relay = await readRelayLease(options["relay-file"], seconds);
    } catch {
      log("error", { stage: "relay-file", reason: "Expected a private TURN lease valid for the whole test" });
      return 2;
    }
  }
  let stage = "launch-chromium";
  try {
    browser = await chromium.launch({
      headless: !options["prepare-session"],
      ...(options.channel ? { channel: options.channel } : {}),
      args: ["--autoplay-policy=no-user-gesture-required"],
    });
    stage = "load-browser-session";
    const context = await browser.newContext(
      options["session-file"] && !options["prepare-session"] ? { storageState: options["session-file"] } : {},
    );
    const page = await context.newPage();
    if (options["prepare-session"]) {
      stage = "save-browser-session";
      await page.goto(url.origin, { waitUntil: "domcontentloaded", timeout: 30000 });
      const prompt = createInterface({ input: process.stdin, output: process.stderr });
      try {
        await prompt.question("Sign in with your own account in Chromium. Then press Enter here to save the session. ");
      } finally {
        prompt.close();
      }
      const state = await context.storageState({ indexedDB: true });
      await writeFile(options["session-file"], JSON.stringify(state), { mode: 0o600, flag: "wx" });
      log("session-saved");
      return 0;
    }
    await page.addInitScript(installAudioProbe, { meetingOrigin: url.origin, relay });
    stage = "open-meeting";
    const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (response && !response.ok()) {
      log("error", { stage, status: response.status() });
      return 2;
    }
    if (relay && new URL(page.url()).origin !== url.origin) {
      log("error", { stage, reason: "Relay-only checks require the room to stay on the invitation origin" });
      return 2;
    }
    log("started", { name: options.name, seconds, expectedIncomingStreams: peers });
    stage = "sample-media";
    const end = Date.now() + seconds * 1000;
    let incomingStreams = 0;
    let outgoingPackets = false;
    let microphoneEnergy = false;
    let captureStarted = false;
    while (Date.now() < end && !page.isClosed()) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const sample = await page.evaluate(() => window.meetingAudioCheck?.()).catch(() => null);
      if (!sample) continue;
      captureStarted ||= sample.capture.running;
      log("media", sample);
      let incomingInSample = 0;
      for (const path of sample.paths) {
        for (const row of path.audio) {
          if (row.direction === "outbound-rtp" && row.packets > 0) outgoingPackets = true;
          if (row.direction === "media-source" && row.energy > 0.000001) microphoneEnergy = true;
          if (row.direction === "inbound-rtp" && row.packets > 0 && row.energy > 0.000001) {
            incomingInSample += 1;
          }
        }
      }
      incomingStreams = Math.max(incomingStreams, incomingInSample);
    }
    const passed = outgoingPackets && microphoneEnergy && incomingStreams >= peers;
    log("result", {
      passed,
      generatedMicStarted: captureStarted,
      outgoingPackets,
      microphoneEnergy,
      incomingStreamsWithDecodedAudio: incomingStreams,
    });
    return passed ? 0 : 1;
  } catch {
    // Playwright errors can contain the join URL. Report only the failed stage.
    log("error", { stage });
    return 2;
  } finally {
    await browser?.close().catch(() => {});
  }
}

process.exitCode = await run();
