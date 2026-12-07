# Meeting audio check

Run a short browser-based audio test from a shell on Linux or macOS. Chromium runs headlessly, so the machine needs no open browser window, microphone, or speakers. The test sends a quiet two-note cue every 15 seconds and measures the incoming audio that Chromium decodes. Use it only in a designated test room with participants who know the cue will play.

## Install

Use Node.js 20 or later.

```sh
npm ci
npx playwright install chromium
```

On Linux, if Chromium reports missing system libraries, install them with `npx playwright install --with-deps chromium` on a machine where you have permission to install packages. If an existing Chrome installation is available, use `--channel chrome` when running the test.

## Run

1. Ask the meeting organizer for a fresh, one-time join link for the test room. Have them send it privately. Save it in a private local file, for example `~/meeting-join.private.json`, in the format `{"url":"https://your-one-time-test-join-link"}`. Set its permissions to owner-only, for example with `chmod 600 ~/meeting-join.private.json`. Keep it out of Git, shell history, and shared logs.
2. Have a second test participant join from another machine and speak or run this same checker with their own join link. Start the two checks close together.
3. Run the checker. Change `--peers` to the number of incoming audio streams you expect to test simultaneously.

```sh
npm run check -- --join-file ~/meeting-join.private.json --name cloud-a --seconds 60 --peers 1
```

The name labels the report. The organizer sets the name shown in the room when issuing the join link. Delete the private file when finished.

## Read the output

The final JSON line reports whether generated microphone audio started, the local browser sent audio packets, and it decoded audio on the requested number of incoming streams. Exit code `0` means those local checks passed. Exit code `1` means the checks did not pass. Exit code `2` means a setup or runtime error occurred. To verify that your cue reached other participants, check their receive results or ask whether they heard it.

The intermediate lines include connection state, direct or relayed candidate type, protocol when available, and packet and energy counters. They omit URLs, credentials, IP addresses and raw signaling. This test covers browser media on the machine where it runs. Its generated source does not test a physical microphone or speaker, or the interactive sign-in flow.
