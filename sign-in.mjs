import { readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

let stage = "arguments";
try {
  const { values } = parseArgs({ options: {
    "mesh-bin": { type: "string" },
    "session-file": { type: "string" },
    "room-file": { type: "string" },
    name: { type: "string" },
  } });
  if (!values["mesh-bin"] || !values["session-file"] || !values["room-file"] ||
      resolve(values["session-file"]) === resolve(values["room-file"])) {
    console.error("Usage: npm run sign-in -- --mesh-bin PATH --session-file PATH --room-file PATH [--name NAME]");
    process.exitCode = 2;
  } else {
    stage = "read the private test-room invitation";
    const room = new URL(JSON.parse(await readFile(values["room-file"], "utf8")).url);
    if (room.protocol !== "https:" || room.username || room.password || room.hash ||
        room.searchParams.has("token") || room.searchParams.has("session")) throw new Error();
    const origin = room.origin;

    stage = "load installed SDKs";
    const meshRequire = createRequire(await realpath(values["mesh-bin"]));
    const checkerRequire = createRequire(resolve("package.json"));
    const { bytesToBase58, signDetached, verifyDetached } = await import(
      pathToFileURL(meshRequire.resolve("@decentnetwork/peer/dist/index.js")).href
    );
    const { request } = checkerRequire("playwright");

    const browserSession = await request.newContext({ baseURL: origin, timeout: 15000 });
    try {
      stage = "read the local Beagle identity";
      const identityDir = process.env.DECENT_PEER_HOME || resolve(homedir(), ".decent-peer");
      const keypair = JSON.parse(await readFile(resolve(identityDir, "peer.save"), "utf8"));
      if (keypair.format !== "decent-peer-tox-keypair-v1" ||
          !/^[0-9a-f]{64}$/i.test(keypair.publicKey) ||
          !/^[0-9a-f]{64}$/i.test(keypair.secretKey)) throw new Error();
      const publicKey = Buffer.from(keypair.publicKey, "hex");
      const userid = bytesToBase58(publicKey);

      stage = "request a meeting sign-in challenge";
      const challenge = await browserSession.get("/api/auth/nonce", { maxRedirects: 0 });
      if (!challenge.ok()) throw new Error();
      const { nonce } = await challenge.json();
      if (typeof nonce !== "string" || !/^[a-z0-9_-]{16,256}$/i.test(nonce)) throw new Error();

      stage = "sign the meeting challenge locally";
      const challengeBytes = Buffer.from(`decent-auth\n${origin}\n${nonce}`);
      const secretKey = Buffer.from(keypair.secretKey, "hex");
      let signature;
      try {
        signature = signDetached(secretKey, challengeBytes);
      } finally {
        secretKey.fill(0);
      }
      if (!verifyDetached(publicKey, challengeBytes, signature)) throw new Error();

      stage = "verify the signed meeting session";
      const authenticated = await browserSession.post("/api/auth/decent", {
        maxRedirects: 0,
        data: {
          origin,
          nonce,
          userid,
          sig: Buffer.from(signature).toString("hex"),
          ...(values.name ? { name: values.name } : {}),
          via: "cli",
        },
      });
      if (!authenticated.ok()) throw new Error();
      const meResponse = await browserSession.get("/api/auth/me", { maxRedirects: 0 });
      const me = await meResponse.json();
      if (!meResponse.ok() || !me.authenticated || me.userid !== userid) throw new Error();

      stage = "save the private sign-in";
      await writeFile(values["session-file"], JSON.stringify(await browserSession.storageState()), {
        mode: 0o600,
        flag: "wx",
      });
      console.log("Meeting signed in with your Beagle user ID. Private session saved.");
    } finally {
      await browserSession.dispose();
    }
  }
} catch {
  console.error(`Sign-in helper failed at: ${stage}.`);
  process.exitCode = 1;
}
