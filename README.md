# Relay3D Runtime

Turn a phone into a sensor for a live 3D twin. Use a second phone, tablet or laptop as the viewer. Both devices use a browser. Only the host needs to run a server.

This MIT-licensed project includes the browser runtime, a small read-only relay and a local package viewer. You can run all three without a Relay3D account, a subscription, an AI key or a GPU server. Hosting and network costs are yours. The authoring studio and managed hosting service are separate products.

## Try it on one computer

With Node.js 22 or newer and npm installed, run:

```sh
git clone https://github.com/PhillipAlexanderYoung/relay3d-runtime.git
cd relay3d-runtime
npm ci --omit=dev --ignore-scripts
npm test
npm start
```

1. Open http://127.0.0.1:8787 in two browser windows.
2. In the first window, choose **Share this phone** and **Copy private link**.
3. In the other window, choose **View another phone**, paste the link and open it. Choose **Join as viewer**.
4. Compare the six digits on the two screens. Choose **Allow viewing** on the first screen if they match and you expect this viewer.
5. Choose **Send pulse**. Both counters should advance. Try pausing or ending the session.

## Use two phones

The devices need to reach the same trusted HTTPS address. A phone's localhost refers to the phone itself, so a laptop's localhost URL won't work on a different device. Serve the app at the root of a dedicated origin. A private network with trusted TLS also works.

On a server running Node and a TLS reverse proxy, put these settings in the service environment. Keep the host key out of source control, browser URLs and logs. Generate it once and store it securely for the person starting sessions.

```sh
export RELAY3D_ORIGIN=https://relay.example.com
export RELAY3D_HOST_KEY="$(openssl rand -hex 32)"
npm start
```

Replace the example name with your domain. Use an access key for any reachable service. Without one, **anyone who can reach the service can start rooms**. One common configuration for Caddy on the same machine is:

```caddy
relay.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Other reverse proxies must preserve the Host and Origin headers and forward WebSocket upgrades on /link. Keep the raw HTTP port private. Run a single process per origin and configure rate limits at your proxy before exposing it to the internet.

- **Phone one** opens the HTTPS address, enters the host key if configured, and chooses **Share this phone**.
- **Phone two** scans the QR code with its regular camera and opens the invitation in its browser. Alternatively, paste the private link into **View another phone** on the same host.
- Confirm the matching numbers and approve on phone one. Allow motion access if prompted. Keep the source tab visible and the device awake. Tilt it or tap **Send pulse** to see the change on phone two. Either device can end the link.

Tilt and battery depend on the browser, permissions and hardware. Missing values appear as dashes. Pulse works without sensors. This is a foreground experience. When the source tab is hidden, readings pause or the connection can drop. Reconnect with a new invitation. Don't use it for unattended monitoring or critical alerts.

## Use your own model

On the viewer select **Use a different 3D twin** and open an unencrypted, stripped Relay3D PhysicalRemotePack v1 JSON file. The model stays in that browser. The source sends measurements only. Tilt moves the whole model, with angles scaled to keep the screen visible.

The viewer accepts files up to 8 MiB and up to 256 objects, subject to additional mesh limits. It supports a subset of embedded static meshes, transforms and simple solids. It ignores unsupported parts, external assets, media, scripts, device bindings and commands. The built-in phone works with a flat fallback when WebGL 2 is unavailable. Custom 3D models require WebGL 2.

## Privacy and limits

- Sharing is opt-in, one source and one viewer. Only pitch, roll, battery percentage, charging state, pulse count, sharing state and a sequence number are sent. No camera, microphone, GPS, contacts, screen capture or remote commands.
- The source generates a fresh AES-256-GCM key. The key travels in the invitation URL fragment and is stripped from the address bar. Readings are encrypted in the browser, with the room ID authenticated. The server sees network addresses, pairing tokens, timings and frame sizes. Trust the host that serves the JavaScript. Protect the invitation like a password, including copies in chat, QR scanners and clipboard history. Anyone with the complete invitation can attempt to join. The comparison code confirms the invitation, not the identity of a person.
- Rooms exist only in memory. Invitations expire after two minutes or one claim. Approve within one minute after the viewer joins. Leaving or ending closes the pair. Sessions expire after four hours, after 60 seconds without frames, or on server restart. No session history or model storage.
- Default limits are 32 concurrent rooms, 30 frames per second per sender with a bounded burst, and 2 KiB per encrypted frame. The browser normally sends 10 readings per second. The relay is a single-process reference implementation. Review and harden your own deployment before serving untrusted users.

## Configuration

- HOST and PORT default to 127.0.0.1 and 8787.
- RELAY3D_ORIGIN restricts connections to the exact HTTPS origin. Plain HTTP is supported only for loopback development.
- RELAY3D_HOST_KEY optionally protects room creation. A viewer only needs the invitation.

For embedding a custom access policy, import `createRelayServer` from `server.js`. A host can provide either `authorizeCreate(key, request)` returning exactly true, or `ownerForCreate(request)` returning a stable, opaque owner ID. The owner policy reserves one room per ID in the current server process. A null return denies access. Both functions may be asynchronous. A viewer still needs only the one-time invitation. The standalone runtime has no dependency on a hosted service.

## Optional operations checks

GET `/healthz` checks the process. GET `/readyz` also checks the host's optional `readiness()` callback. Both respond with a single `ok` flag. Failed readiness returns HTTP 503. The server exposes `relayMetrics()` to an embedding host with aggregate counts only.

For a standalone deployment you can enable two independent operations features. Give each a distinct random value such as the result of `openssl rand -hex 32`. Keep both values out of browser code, URLs and logs. Leave them unset to disable them.

- `RELAY3D_METRICS_KEY` enables GET `/internal/metrics` with an Authorization Bearer header. This reports room, peer and frame counts without any room IDs or readings. Restrict the route to your monitoring network.
- `RELAY3D_PROBE_KEY` allows a trusted monitor to create one short-lived test room by passing this value as the create message key. It has a separate slot, lasts at most 30 seconds and cannot access another room. Treat the probe key as a secret that can start sessions.

After a dropped connection, choose **Create a fresh invitation** on the source. The viewer scans it again. The old invitation is invalidated, and sharing requires approval each time.

## License

[MIT](LICENSE). Third-party packages retain their own licenses. Contributions should use original code and synthetic test data. Never include private device packages, keys or active invitations in issues.
