# Relay3D Runtime

Relay3D turns things you care about into digital twins. A turntable can have a cabinet, a record, a tonearm and a speed selector. In Relay3D Studio you can position those parts, animate them and bind controls to them. Export the twin as a `.remote.json` file and take it with you.

This repository is the free, MIT-licensed **browser viewer and relay**. Open a compatible file, turn it around and inspect the model on a laptop, tablet or phone. You can also link a phone as a motion sensor. One browser is enough to start.

[Explore Relay3D Studio](https://relay3d.knoxnetvms.com/discover) · [Build a twin](https://relay3d.knoxnetvms.com/?mode=build) · [Get the runtime](https://github.com/PhillipAlexanderYoung/relay3d-runtime/releases/latest)

![The Marigold 45 turntable open in the Relay3D runtime, with its grooved record, walnut cabinet and tonearm](docs/media/runtime-turntable.jpg)

*Marigold 45 is the original example included in this repository. Open it from the viewer or use the file in your own project.* [Download the turntable](https://github.com/PhillipAlexanderYoung/relay3d-runtime/raw/refs/heads/main/examples/turntable.remote.json)

## Run the viewer

With Node.js 22 or newer and npm installed, start a local copy. No account, API key or subscription is required.

```sh
git clone https://github.com/PhillipAlexanderYoung/relay3d-runtime.git
cd relay3d-runtime
npm ci --omit=dev --ignore-scripts
npm start
```

1. Open [the local viewer](http://127.0.0.1:8787).
2. Select **Try the turntable**. Drag sideways across the model to see the cabinet, record and arm from different angles.
3. Select **Open a local twin** to inspect your own file. It stays in this browser.

![A browser opens the included turntable and rotates it with a sideways drag](docs/media/open-a-twin.gif)

*Captured in the running viewer. You can also open the* [still image](docs/media/runtime-turntable.jpg).

## Take a twin from Studio to the runtime

| Action | Where it happens |
| --- | --- |
| Build a model, edit its parts, pose the scene, add animations and bind controls | Relay3D Studio |
| Export an unencrypted PhysicalRemotePack v1 with secrets stripped | Relay3D Studio |
| Open the file and rotate the assembled model | This runtime, in one browser |
| Move the model with a phone’s tilt and display available readings | This runtime, with an optional relay session |

The viewer supports embedded static meshes, colors, transforms and simple solids. Choose a pack up to 8 MiB with at most 256 objects. Custom models require WebGL 2. Use Studio for animation clips, individual control bindings, audio, external assets and password-protected packs. Camera and device command integrations belong in the authoring and integration environment.

![Relay3D Studio’s record shelf with Night Signal, Motor City Sessions and Field Notes](docs/media/relay3d-studio-record-shelf.jpg)

*In Studio, select a record on the shelf to inspect its package, open it or download it. The shelf shows how different twins can travel in the same file format.* [Visit the record shelf](https://relay3d.knoxnetvms.com/discover#records)

## Add a live sensor

Open the runtime in two windows on one computer to try the whole flow. In the first, select **Share this phone** and **Copy private link**. In the second, select **View another phone**, paste the link, open it and choose **Join as viewer**. Compare the six digits on both screens and select **Allow viewing** on the source. **Send pulse** works even on a computer without motion sensors.

On a phone with motion access, tilting the source moves the whole model in the viewing browser. The viewer shows pitch, roll, supported battery and charging readings, and pulses. Models stay local to each browser. The relay forwards encrypted readings while the source tab is open.

To use two physical devices, serve the runtime from a trusted HTTPS address they can both reach. The software is free to self-host. You choose the machine, network and hosting provider. [Self-hosting, privacy and operating limits](docs/self-hosting.md)

## Work on the runtime

Run `npm test` to check the model reader, pairing, encryption and relay. The [model reader](public/twin.js), [browser session](public/app.js) and [relay server](server.js) are small entry points for contributors. The [turntable package](examples/turntable.remote.json) is an editable example of the public file format. Contributions are welcome under the [MIT license](LICENSE). Use original assets and synthetic readings in demos.
