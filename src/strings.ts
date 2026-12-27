import { defineStrings, useStrings } from './lib/i18n';

export const S = defineStrings({
  uk: {
    close: 'Закрити', back: 'Назад', cancel: 'Скасувати', done: 'Готово', delete: 'Видалити', settings: 'Налаштування', off: 'Вимк.', auto: 'Авто', on: 'Увімк.',
    // camera
    enableCam: 'Увімкнути камеру', camIntro: 'Камера працює лише в цьому браузері. Кадри зберігаються на пристрої.',
    camDenied: 'Доступ до камери заборонено. Дозвольте камеру в налаштуваннях браузера для цього сайту.', camNone: 'Камеру не знайдено. Можна відкрити фото з галереї.',
    camBusy: 'Камера зайнята іншою програмою.', camInsecure: 'Камера працює лише через HTTPS або localhost.', camEnded: 'Камеру відʼєднано.', retry: 'Повторити',
    import: 'Імпорт фото', demo: 'Демо-фото', shutter: 'Зробити знімок', flip: 'Змінити камеру', library: 'Галерея', last: 'Останній кадр',
    hist: 'Гістограма', zebra: 'Зебра', peak: 'Фокус', level: 'Рівень', grid: 'Сітка', ratio: 'Кадр', timer: 'Таймер', flash: 'Спалах', look: 'Лук', autofix: 'Авто-чистка', video: 'Відео', stab: 'Стабіліз.', recStart: 'Почати запис', recStop: 'Зупинити запис', recFail: 'Цей браузер не зміг записати відео.', clipHint: 'Відео не потрапляє в галерею застосунку. Збережіть його зараз.',
    gThirds: 'Третини', gGolden: 'Золотий', gCross: 'Центр',
    ev: 'Експозиція', iso: 'ISO', wb: 'Баланс білого', tint: 'Відтінок', focus: 'Фокус', zoom: 'Зум', reset: 'Скинути',
    isoAuto: 'Браузер сам керує ISO та витримкою. Яскравість кадру міняє EV.', focusAuto: 'На цьому пристрої фокус лише автоматичний.',
    levelDenied: 'Немає доступу до гіроскопа.', saved: 'Збережено', processing: 'Обробка', noWebgl: 'Цей браузер не підтримує WebGL2, а без нього обробка неможлива.', captureFail: 'Не вдалося зробити кадр. Спробуйте ще раз.',
    // library
    empty: 'Тут будуть ваші знімки', emptyText: 'Зробіть кадр або відкрийте фото з галереї: HEIC, JPEG, PNG, WebP.', select: 'Вибрати', paste: 'Вставити налаштування', camera: 'Камера', importFail: 'Не вдалося відкрити', unsaved: 'Не вистачає місця або приватний режим. Ці фото зникнуть після закриття вкладки, експортуйте їх:', photos: 'фото', confirmDelete: 'Видалити вибрані фото назавжди?', pasted: 'Налаштування застосовано',
    // editor
    opening: 'Відкриваю фото', openFail: 'Не вдалося відкрити фото', undo: 'Скасувати дію', redo: 'Повторити дію', hold: 'Затисніть: оригінал', split: 'До / Після', export: 'Експорт', before: 'До', after: 'Після',
    tFlare: 'Промені', tErase: 'Гумка', tLock: 'Обличчя', tLook: 'Луки', tLight: 'Світло', tOptic: 'Оптика', tColor: 'Колір',
    flareAuto: 'Прибрати промені й покращити', flareOn: 'Чистку увімкнено', ray: 'Промені', halo: 'Ореол', angle: 'Кут смуг', threshold: 'Поріг яскравості', sources: 'Джерел світла', rays: 'променів', tapHint: 'Лишилася смуга? Торкніться її.', noStreak: 'Тут смуги не видно. Проведіть уздовж неї лінію в «Гумці».', enhance: 'Покращити фото', noLights: 'Яскравих джерел світла не знайдено. Знизьте поріг або скористайтеся гумкою.',
    ai: 'AI Deep De-Flare', aiSetup: 'Підключити AI', aiWork: 'AI прибирає промені…', aiFail: 'AI не відповів', aiNone: 'Немає що надсилати: променів не знайдено.', aiSend: 'Фото (зменшене до 1280 px) буде надіслано вашому AI-провайдеру. Надіслати?', send: 'Надіслати',
    line: 'Лінія', brush: 'Пензлик', size: 'Товщина', lineHint: 'Торкніться променя або проведіть уздовж нього', brushHint: 'Замалюйте пляму відблиску', clear: 'Очистити',
    lockOn: 'Захист людей', lockHint: 'Під маскою пікселі не змінюються: ні промені, ні гумка, ні AI, ні шумодав.', lockScan: 'Шукаю людей…', lockNone: 'Людей не знайдено. Захист можна домалювати пальцем.', lockFail: 'Модель не завантажилась. Захист можна домалювати пальцем.', people: 'Людей у кадрі', addMask: 'Додати', eraseMask: 'Стерти', showMask: 'Показати маску',
    amount: 'Інтенсивність', original: 'Оригінал', g7x: 'G7 X', film: 'Плівка', mine: 'Мої', savePreset: 'Зберегти пресет', presetName: 'Назва пресета', copy: 'Копіювати налаштування', copied: 'Скопійовано. Відкрийте інше фото й вставте.', noPresets: 'Збережіть поточні налаштування як пресет.', resetAll: 'Скинути все',
    exposure: 'Експозиція', contrast: 'Контраст', highlights: 'Світлі', shadows: 'Тіні', whites: 'Білі', blacks: 'Чорні', dehaze: 'Димка', clarity: 'Чіткість', denoise: 'Шумодав', sharp: 'Різкість', temp: 'Температура', vibrance: 'Соковитість', saturation: 'Насиченість',
    gpuLost: 'Браузер звільнив памʼять відеокарти. Відновлюю…',
    // export
    rendering: 'Рендер у повній роздільності', format: 'Формат', quality: 'Якість', share: 'Зберегти / Поділитися', download: 'Завантажити файл', downloadOrig: 'Оригінал без змін', exifKept: 'EXIF збережено', exifNew: 'В оригіналі немає EXIF, записано лише дату', exifNo: 'EXIF зберігається лише в JPEG', forcedJpeg: 'Фото завелике для PNG/WebP у цьому браузері, збережено JPEG у повній роздільності.', webpNo: 'Цей браузер не вміє записувати WebP, збережено PNG.', exportFail: 'Експорт не вдався', unreadable: 'Частину знімків не вдалося прочитати. Нічого не видалено: спробуйте перезавантажити.', reload: 'Перезавантажити', crash: 'Щось пішло не так. Ваші фото на місці.', licenses: 'Ліцензії',
    // settings
    language: 'Мова', camSection: 'Камера', autoDeflare: 'Чистити одразу: видошукач, знімки й фото з галереї', autoDeflareHint: 'Оригінал зберігається завжди', exportSection: 'Експорт', aiSection: 'AI Deep De-Flare (необовʼязково)', aiText: 'Застосунок повністю працює без ключа. Ключ зберігається лише в цьому браузері й надсилається тільки обраному провайдеру.', provider: 'Провайдер', custom: 'Свій URL', apiKey: 'API-ключ', model: 'Модель', url: 'Адреса ендпоінта', removeKey: 'Видалити ключ',
    offline: 'Офлайн', offlineReady: 'Моделі завантажено: усе працює без інтернету.', offlineNo: 'Моделі ще не збережено на пристрої.', offlineGet: 'Завантажити (19 МБ)', offlineLoading: 'Завантажую…', storageUsed: 'Зайнято',
  },
  en: {
    close: 'Close', back: 'Back', cancel: 'Cancel', done: 'Done', delete: 'Delete', settings: 'Settings', off: 'Off', auto: 'Auto', on: 'On',
    enableCam: 'Turn on camera', camIntro: 'The camera runs only in this browser. Shots stay on your device.',
    camDenied: 'Camera access is blocked. Allow the camera for this site in the browser settings.', camNone: 'No camera found. You can open a photo from the gallery.',
    camBusy: 'The camera is used by another app.', camInsecure: 'The camera needs HTTPS or localhost.', camEnded: 'The camera was disconnected.', retry: 'Try again',
    import: 'Import photo', demo: 'Demo photo', shutter: 'Take photo', flip: 'Switch camera', library: 'Library', last: 'Last shot',
    hist: 'Histogram', zebra: 'Zebra', peak: 'Peaking', level: 'Level', grid: 'Grid', ratio: 'Frame', timer: 'Timer', flash: 'Flash', look: 'Look', autofix: 'Auto clean', video: 'Video', stab: 'Stabilise', recStart: 'Start recording', recStop: 'Stop recording', recFail: 'This browser could not record the video.', clipHint: 'Videos are not kept in the app library. Save this one now.',
    gThirds: 'Thirds', gGolden: 'Golden', gCross: 'Centre',
    ev: 'Exposure', iso: 'ISO', wb: 'White balance', tint: 'Tint', focus: 'Focus', zoom: 'Zoom', reset: 'Reset',
    isoAuto: 'The browser controls ISO and shutter. Use EV to change brightness.', focusAuto: 'Focus is automatic on this device.',
    levelDenied: 'No access to the motion sensor.', saved: 'Saved', processing: 'Processing', noWebgl: 'This browser has no WebGL2, which photo processing needs.', captureFail: 'The shot failed. Try again.',
    empty: 'Your shots will appear here', emptyText: 'Take a photo or open one from the gallery: HEIC, JPEG, PNG, WebP.', select: 'Select', paste: 'Paste settings', camera: 'Camera', importFail: 'Could not open', unsaved: 'Not enough space, or private mode. These photos disappear when the tab is closed, export them:', photos: 'photos', confirmDelete: 'Delete the selected photos forever?', pasted: 'Settings applied',
    opening: 'Opening photo', openFail: 'Could not open the photo', undo: 'Undo', redo: 'Redo', hold: 'Hold: original', split: 'Before / After', export: 'Export', before: 'Before', after: 'After',
    tFlare: 'Rays', tErase: 'Eraser', tLock: 'Faces', tLook: 'Looks', tLight: 'Light', tOptic: 'Optics', tColor: 'Color',
    flareAuto: 'Remove rays and enhance', flareOn: 'Cleaning is on', ray: 'Rays', halo: 'Halo', angle: 'Streak angle', threshold: 'Brightness threshold', sources: 'Lights', rays: 'rays', tapHint: 'A streak is left? Tap it.', noStreak: 'No streak seen here. Drag a line along it in Eraser.', enhance: 'Enhance photo', noLights: 'No bright light sources found. Lower the threshold or use the eraser.',
    ai: 'AI Deep De-Flare', aiSetup: 'Connect AI', aiWork: 'AI is removing rays…', aiFail: 'AI did not respond', aiNone: 'Nothing to send: no rays found.', aiSend: 'The photo (reduced to 1280 px) will be sent to your AI provider. Send it?', send: 'Send',
    line: 'Line', brush: 'Brush', size: 'Width', lineHint: 'Tap a ray or drag along it', brushHint: 'Paint over the flare spot', clear: 'Clear',
    lockOn: 'Protect people', lockHint: 'Pixels under the mask never change: not by rays, eraser, AI or denoise.', lockScan: 'Looking for people…', lockNone: 'No people found. You can paint the protection by hand.', lockFail: 'The model did not load. You can paint the protection by hand.', people: 'People in the frame', addMask: 'Add', eraseMask: 'Erase', showMask: 'Show mask',
    amount: 'Intensity', original: 'Original', g7x: 'G7 X', film: 'Film', mine: 'Mine', savePreset: 'Save preset', presetName: 'Preset name', copy: 'Copy settings', copied: 'Copied. Open another photo and paste.', noPresets: 'Save the current settings as a preset.', resetAll: 'Reset all',
    exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', whites: 'Whites', blacks: 'Blacks', dehaze: 'Dehaze', clarity: 'Clarity', denoise: 'Denoise', sharp: 'Sharpness', temp: 'Temperature', vibrance: 'Vibrance', saturation: 'Saturation',
    gpuLost: 'The browser released GPU memory. Restoring…',
    rendering: 'Rendering at full resolution', format: 'Format', quality: 'Quality', share: 'Save / Share', download: 'Download file', downloadOrig: 'Untouched original', exifNew: 'The original has no EXIF, only the date was written', exifKept: 'EXIF kept', exifNo: 'EXIF is kept in JPEG only', forcedJpeg: 'Too large for PNG/WebP in this browser, saved as full-resolution JPEG.', webpNo: 'This browser cannot write WebP, saved as PNG.', exportFail: 'Export failed', unreadable: 'Some photos could not be read. Nothing was deleted: try reloading.', reload: 'Reload', crash: 'Something went wrong. Your photos are safe.', licenses: 'Licences',
    language: 'Language', camSection: 'Camera', autoDeflare: 'Clean right away: viewfinder, shots and imported photos', autoDeflareHint: 'The original is always kept', exportSection: 'Export', aiSection: 'AI Deep De-Flare (optional)', aiText: 'The app works fully without a key. The key stays in this browser and is sent only to the provider you choose.', provider: 'Provider', custom: 'Own URL', apiKey: 'API key', model: 'Model', url: 'Endpoint address', removeKey: 'Remove key',
    offline: 'Offline', offlineReady: 'Models are stored: everything works without internet.', offlineNo: 'Models are not stored on the device yet.', offlineGet: 'Download (19 MB)', offlineLoading: 'Downloading…', storageUsed: 'Used',
  },
});
export const useT = () => useStrings(S);
export type T = ReturnType<typeof useT>;
