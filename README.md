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

1. Download [Marigold 45](examples/turntable.remote.json?raw=true). In Studio’s **Build** view, open the workspace menu (**•••**), choose **Files & sharing**, then **Import file**.
2. Select **Counterweighted tonearm** to work on one part, or **Walnut cabinet** to select the root of the assembled twin. Studio is where you pose parts, animate them and bind controls.
3. With **Walnut cabinet** selected, open **••• → Files & sharing → Export model pack**. The cabinet includes its three children. For this public example, leave the export options unchecked. Choose **Download**, then **New version** if Studio offers it.
4. In the runtime choose **Open a local twin** and select the exported file. Drag to see the assembled geometry.

![The Marigold 45 model open for editing in Relay3D Studio](docs/media/turntable-in-studio.jpg)

The viewer draws supported embedded meshes and simple solids with their colors and positions. Choose a pack up to 8 MiB with at most 256 objects. Custom models require WebGL 2. Studio provides animation playback, individual control bindings, audio and password-protected packs.

<details>
<summary>See more Relay3D files on the record shelf</summary>

![Relay3D Studio’s record shelf with Night Signal, Motor City Sessions and Field Notes](docs/media/relay3d-studio-record-shelf.jpg)

Select a sleeve to inspect its package, open the twin in Studio or download the file. [Visit the record shelf](https://relay3d.knoxnetvms.com/discover#records)

</details>

## Add a live sensor

Open the runtime in two windows on one computer to try the whole flow. In the first, select **Share this phone** and **Copy private link**. In the second, select **View another phone**, paste the link, open it and choose **Join as viewer**. Compare the six digits on both screens and select **Allow viewing** on the source. **Send pulse** works even on a computer without motion sensors.

On a phone with motion access, tilting the source moves the whole model in the viewing browser. The viewer shows pitch, roll, supported battery and charging readings, and pulses. Models stay local to each browser. The relay forwards encrypted readings while the source tab is open.

To use two physical devices, serve the runtime from a trusted HTTPS address they can both reach. The software is free to self-host. You choose the machine, network and hosting provider. [Self-hosting, privacy and operating limits](docs/self-hosting.md)

## Work on the runtime

Run `npm test` to check the model reader, pairing, encryption and relay. The [model reader](public/twin.js), [browser session](public/app.js) and [relay server](server.js) are small entry points for contributors. The [turntable package](examples/turntable.remote.json) is an editable example of the public file format. Contributions are welcome under the [MIT license](LICENSE). Use original assets and synthetic readings in demos.
