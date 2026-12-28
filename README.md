# OpticLab — camera and photo lab in your browser

**Free, offline-first camera and photo editor PWA for the phone.** Take a photo or open one from the gallery, and the app finds the light streaks that lamps and the sun leave on the lens, removes them and gently evens out the light. Photos are processed on your device: no sign-up, no servers.

🇺🇦 [Українською ↓](#українською) · Interface: English / Українська

**▶ Live demo:** https://opticlab-6u7.pages.dev (best opened on a phone)

> 🚧 **In development.** The app works, but it is still being built and tested on real phones, so things change often. Found a problem? Please open an issue.

<p>
  <img src="docs/screenshots/camera.png" width="23%" alt="Camera with histogram, grid and manual controls" />
  <img src="docs/screenshots/clean.png" width="23%" alt="Before and after: a light streak removed" />
  <img src="docs/screenshots/looks.png" width="23%" alt="Colour looks" />
  <img src="docs/screenshots/library.png" width="23%" alt="Library" />
</p>

## Features

- **Streak removal** — finds rays and streaks from lamps and the sun, subtracts them and rebuilds what was underneath. A quick version runs already in the viewfinder, and the shot keeps what you saw. Imported photos are cleaned by themselves too; the original is always kept, and one tap turns the cleaning off.
- **Finish by hand** — tap a streak that is left, draw along it, or paint over a flare spot with the eraser.
- **People protection** — faces and people are found on the device and masked, so their pixels are not changed by streak removal, eraser, AI or denoise. The mask can be corrected with a finger.
- **Camera** — exposure, white balance, tint, focus and zoom (what the browser allows), histogram, zebra, focus peaking, level, grids, timer, frame ratios, video with digital stabilisation.
- **Looks and light** — compact-camera and film style looks with adjustable intensity, your own presets, exposure, highlights, shadows, dehaze, clarity, denoise, sharpness, colour.
- **Export** — full resolution JPEG (with EXIF), PNG or WebP; HEIC, JPEG, PNG and WebP import.
- **Installable & offline** — after the first visit and a one-time model download (19 MB) it works without internet.
- **Two languages** — English and Ukrainian, picked from the browser language and switchable in Settings.

It is not magic: a very wide or rainbow-coloured streak can leave a faint trace. The hand tools are there for that.

## Quick start

Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev          # http://localhost:5173
```

Production build with the service worker (offline mode and installing work here):

```bash
npm run build && npm run preview   # http://localhost:4173
```

### On a phone

The camera and motion sensors only work on a secure origin (HTTPS or `localhost`). For a test on the same Wi-Fi:

```bash
npm run dev:lan      # self-signed HTTPS on your local network
```

Open the `Network` address from the console on the phone and accept the certificate warning. Offline mode and installing need a real certificate: use the deployed site or a tunnel (`npx cloudflared tunnel --url http://localhost:4173` after `npm run preview`).

**Install:** on iPhone open the site in Safari → Share → Add to Home Screen; on Android open it in Chrome → Install.

## Deploy

It is a static site: any host works (Cloudflare Pages, Vercel, Netlify). Build command `npm run build`, output folder `dist`. For a sub-path such as GitHub Pages build with `BASE_PATH=/<repo>/`. All GitHub Pages projects of one user share browser storage, so a separate domain is the better choice if you use the AI mode with your own key.

## Browser limits

- **Viewfinder:** the live picture loses the straight streaks that a smeared lens draws from lamps. Streaks of the sun, and faint or rainbow-coloured rests, go after the shot. The round glow around a lamp stays. The search runs beside the picture in a worker, so the viewfinder does not wait for it. Small mirror copies of lamps go too, once the camera has moved a little.
- **iPhone:** Safari does not let a web page control ISO, shutter speed or exposure. Exposure and white balance are applied to the picture instead, and a shot is taken from the video stream.
- **Storage:** photos live in the browser. Safari can clear the data of a site that has not been used for 7 days, so install the app and save finished photos to the gallery.
- **Video:** a clip records the viewfinder, with its quick cleaning only. Clips are not stored in the app's library.
- **Large photos:** above roughly 16 MP an iPhone saves JPEG only, in full size. Safari cannot write WebP.

## Privacy

Photos, settings and presets stay in your browser (IndexedDB and localStorage). There are no accounts, analytics or cookies, and the usage counter of the MediaPipe library is removed at build time. Exported JPEGs keep the original EXIF, including the location if the photo had one.

The optional AI mode is off until you add your own key (OpenAI, fal.ai or your own endpoint). It sends a reduced copy of the photo to the provider you chose, and asks before every upload. The key is kept in your browser and sent only to that provider.

## How it is built

React 19 · TypeScript · Vite · WebGL2 · Tailwind CSS v4 · MediaPipe Tasks Vision · vite-plugin-pwa (Workbox).

| Folder | What is inside |
| :--- | :--- |
| `src/engine` | WebGL2 engine: light analysis, streak search and subtraction, eraser, people protection, looks, export, EXIF, AI |
| `src/features` | screens: camera, editor, library, settings |
| `src/lib` | storage, settings, translations |

```bash
npm run typecheck    # types only
npm run build        # type check + production build + service worker
```

## License and credits

[MIT](LICENSE). Third-party parts keep their own licences: MediaPipe and its models (Apache 2.0), heic-to / libheif (LGPL 3.0, a separate file), Inter and JetBrains Mono (OFL). Licence texts: [public/licenses.txt](public/licenses.txt).

Photos in the screenshots are CC0 from Wikimedia Commons: [Bat house](https://commons.wikimedia.org/wiki/File:Bat_house_near_Moccasin_Pond_in_Moccasin_Lake_Nature_Park,_Clearwater,_Florida,_19_March_2024_(02).jpg) by MatthewHoobin, [Creek near Lake Louise](https://commons.wikimedia.org/wiki/File:Creek_near_Lake_Louise_in_Banff.jpg) by Rschroeder1985, [Nibiru](https://commons.wikimedia.org/wiki/File:20241211_074827_Nibiru.jpg) by Marcelo Fernandes Siqueira, [Sky](https://commons.wikimedia.org/wiki/File:1382310019425_sky.jpg) by Abc46224.

"G7 X" names a colour style only. The project is not affiliated with Canon.

---

## Українською

**OpticLab** — безкоштовна камера й фоторедактор у браузері, які ставляться на телефон як застосунок і працюють без інтернету. Застосунок знаходить смуги й промені, які лампи та сонце лишають на обʼєктиві, прибирає їх і обережно вирівнює світло. Фото обробляються на вашому пристрої: без реєстрації й серверів.

- Чистка запускається сама для знімків і фото з галереї. Оригінал зберігається завжди, чистку можна вимкнути одним дотиком.
- Якщо смуга лишилася: торкніться її, проведіть уздовж або замалюйте пляму гумкою.
- Захист людей: під маскою пікселі не змінюють ні чистка смуг, ні гумка, ні AI, ні шумодав.
- Камера з гістограмою, зеброю, фокус-пікінгом, рівнем, сітками, таймером і відео зі стабілізацією.
- Луки, власні пресети, світло, чіткість, шумодав, колір, експорт у повній роздільності (EXIF у JPEG).
- Інтерфейс українською та англійською.

> 🚧 **У розробці.** Застосунок працює, але його ще доробляють і тестують на справжніх телефонах, тож усе часто змінюється.

Прямі смуги від ламп зникають уже у видошукачі. Смуги від сонця та слабкі залишки прибираються після знімка. Дуже широка або райдужна смуга може лишити слабкий слід: для цього є ручні інструменти.

**Запуск:** `npm install && npm run dev` → http://localhost:5173. **З телефона в тій самій Wi-Fi:** `npm run dev:lan`, відкрийте адресу `Network` з консолі й прийміть попередження про сертифікат.

**Встановлення:** iPhone: Safari → «Поділитися» → «На екран „Додому“». Android: Chrome → «Встановити». Після першого відкриття зачекайте, поки збережуться моделі (19 МБ): стан видно в «Налаштування → Офлайн».

**AI-режим (необовʼязковий):** працює лише з вашим власним ключем і питає згоди перед кожною відправкою фото.
