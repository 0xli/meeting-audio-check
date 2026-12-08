# Meeting audio check

Run a short browser-based audio test from a shell on Linux or macOS. Chromium runs headlessly, so the machine needs no open browser window, microphone, or speakers. The test sends a quiet two-note cue every 15 seconds and measures the incoming audio that Chromium decodes. Use it only in a designated test room with participants who know the cue will play.

## Install

Use Node.js 20 or later.

```sh
npm ci
npx playwright install chromium
```

On Linux, if Chromium reports missing system libraries, install them with `npx playwright install --with-deps chromium` on a machine where you have permission to install packages. If an existing Chrome installation is available, use `--channel chrome` when running the test.

## Sign in with your Beagle identity from the command line

If you already use Beagle Agent Mesh, you can sign in with that same identity without opening a browser. Save the organizer's private stable test invitation as `~/meeting-room.private.json`, in the form `{"url":"https://your-test-room-invitation"}`. The command signs a fresh challenge for that meeting service using the local Agent Mesh identity. Your private key stays on your computer.

```sh
npm run sign-in -- --mesh-bin "$(command -v mesh)" \
  --room-file ~/meeting-room.private.json --session-file ~/meeting-session.private.json
npm run check -- --room-file ~/meeting-room.private.json \
  --session-file ~/meeting-session.private.json --name cloud-a --seconds 60 --peers 1
```

If you use a non-default Mesh identity, set `DECENT_PEER_HOME` to that identity's folder first. Use the same owner-only session file for future checks. If it expires, run sign-in again with a new session filename. Never send anyone your identity file or saved session.

### Optional relay-only check

If the organizer asks you to test a specific TURN route, use a lease issued to your own identity. Save it in an owner-only JSON file with `iceServer` (`urls`, `username`, `credential`) and `expiresAt` (Unix milliseconds). Pass `--relay-file ~/meeting-relay.private.json` alongside your existing `--room-file` and `--session-file`. The checker forces the supplied relay on the meeting origin and reports numeric connection results. Keep the lease file private and leave the flag off to test the service's usual connection settings.

## Sign in once using a browser window

Ask the organizer for the stable invitation to the test room. Save it as `~/meeting-room.private.json` in the form `{"url":"https://your-test-room-invitation"}`. Use the invitation that opens the specific room for an already signed-in user.

On a computer where you can open a Chromium window, run this once and sign in with your own account. Press Enter in the terminal after you have signed in.

```sh
npm run check -- --room-file ~/meeting-room.private.json \
  --session-file ~/meeting-session.private.json --prepare-session
```

The session file contains account credentials. Keep it owner-only and private. Never put it in Git, a handoff ZIP, or a message. Run the headless check with the same saved session. You can reuse the room link until the organizer removes the room. If your sign-in expires, prepare a new file for your own account.

```sh
npm run check -- --room-file ~/meeting-room.private.json \
  --session-file ~/meeting-session.private.json --name cloud-a --seconds 60 --peers 1
```

## Run with a one-time invitation

1. Ask the meeting organizer for a fresh, one-time join link for the test room. Have them send it privately. Save it in a private local file, for example `~/meeting-join.private.json`, in the format `{"url":"https://your-one-time-test-join-link"}`. Set its permissions to owner-only, for example with `chmod 600 ~/meeting-join.private.json`. Keep it out of Git, shell history, and shared logs.
2. Have a second test participant join from another machine and speak or run this same checker with their own join link. Start the two checks close together.
3. Run the checker. Change `--peers` to the number of incoming audio streams you expect to test simultaneously.

```sh
npm run check -- --join-file ~/meeting-join.private.json --name cloud-a --seconds 60 --peers 1
```

The name labels the report. The organizer sets the name shown in the room when issuing the join link. Delete the private file when finished.

## Read the output

The final JSON line reports whether generated microphone audio started, the local browser sent audio packets, and it decoded audio on the requested number of incoming streams. Exit code `0` means those local checks passed. Exit code `1` means the checks did not pass. Exit code `2` means a setup or runtime error occurred. To verify that your cue reached other participants, check their receive results or ask whether they heard it.

The intermediate lines include connection and gathering state, whether media descriptions are installed, counts by candidate type and transport, numeric ICE errors, and packet and energy counters. They omit URLs, credentials, IP addresses, description content and raw signaling. This test covers browser media on the machine where it runs. Its generated source does not test a physical microphone or speaker, or the interactive sign-in flow.
