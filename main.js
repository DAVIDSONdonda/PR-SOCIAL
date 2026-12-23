const { app, BrowserWindow, session, Menu, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const fsPromises = require('fs').promises;

// ------------------------------------------------------------------
// PROTECTION GLOBALE CONTRE LES EXCEPTIONS APRÈS DESTRUCTION
// ------------------------------------------------------------------
process.on('uncaughtException', (err) => {
    const msg = String(err?.message || err || '');
    if (msg.includes('Object has been destroyed')) {
        console.warn(`[WARNING] Exception ignorée (fenêtre déjà détruite): ${msg}`);
        return;
    }
    console.error(`[ERROR] uncaughtException: ${err?.stack || msg}`);
});

process.on('unhandledRejection', (reason) => {
    console.error(`[ERROR] unhandledRejection: ${reason?.stack || reason}`);
});

let captchaSolver = null;
try {
    captchaSolver = require('./captcha_solver.js');
} catch {}

// ------------------------------------------------------------------
// MODES D'EXÉCUTION (1..5 + manuel/auto)
// ------------------------------------------------------------------
const MANUAL_MODE =
    process.argv.includes('--manual') ||
    process.env.MANUAL_MODE === '1';

const modeArg = process.argv.find(a => ['1', '2', '3', '4', '5'].includes(a)) || '1';
const mode = parseInt(modeArg, 10);
let mainShow = true;
let youtubeShow = true;
let onlyYoutubeMode = false;

if (mode === 1) { mainShow = true; youtubeShow = true; }
else if (mode === 2) { mainShow = false; youtubeShow = false; }
else if (mode === 3) { mainShow = false; youtubeShow = true; }
else if (mode === 4) { mainShow = true; youtubeShow = false; }
else if (mode === 5) {
    onlyYoutubeMode = true;
    mainShow = false;
    youtubeShow = true;
}

const PLATFORM_HOST = 'pr.social';
const INSTAGRAM_HOST = 'instagram.com';
const TARGET_URL = 'https://pr.social/tasks';
const YOUTUBE_HOME = 'https://www.youtube.com/';
const FOLLOW_RETURN_MS = 1000;
const FOLLOW_CLOSE_MS = 10000;
const MAX_TIME_IN_YOUTUBE = 180000;

// ------------------------------------------------------------------
// SWITCHES ANTI-DÉTECTION / WEBRTC / AUTOPLAY
// ------------------------------------------------------------------
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('enable-features', 'PermuteTLSExtensions');
app.commandLine.appendSwitch('disable-webrtc-hw-decoding');
app.commandLine.appendSwitch('disable-webrtc-hw-encoding');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
app.commandLine.appendSwitch('webrtc-ip-handling-policy', 'disable_non_proxied_udp');
app.commandLine.appendSwitch('disable-webrtc-encryption');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const ciphersToBlacklist = [
    'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
    'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256'
];
if (Math.random() > 0.5) {
    app.commandLine.appendSwitch('cipher-suite-blacklist', ciphersToBlacklist.join(','));
}

// ------------------------------------------------------------------
// ÉTAT GLOBAL
// ------------------------------------------------------------------
let mainWindow = null;
let youtubeWindow = null;
let youtubeDirectWindow = null;
let youtubeForceCloseTimeout = null;
let currentProxy = null;
let aProxies = [];
let bProxies = [];
let currentProxyIndex = 0;
let savedMainConfig = null;
let savedYouTubeConfig = null;
let currentGeoInfo = null;
let waitDelayAfterWatch = 10;
let freezeReloadInProgress = false;
let lastLogTimestamp = Date.now();
let inactivityWatcherInterval = null;
let automationEnabled = !MANUAL_MODE;

const secondaryWindowsByWcId = new Map(); // webContents.id -> BrowserWindow
const igTabTimers = new Map(); // win.id -> { returnTimer, closeTimer, fallbackTimer }

const currentFolderName = path.basename(__dirname);
let instanceName = currentFolderName;
if (!instanceName || instanceName === 'ELECTRON' || instanceName === 'aviso-automation') {
    instanceName = 'default-profile';
}
const customUserData = path.join(app.getPath('userData'), `prsocial-${instanceName}`);
app.setPath('userData', customUserData);
app.commandLine.appendSwitch('profile-instance', instanceName);

const RUNNER_SCRIPT_PATH = path.join(__dirname, 'extension_bridge.js');
const COOKIES_PATH = path.join(__dirname, 'cookie-prsocial.json');
const IG_COOKIES_PATH = path.join(__dirname, 'cookie-instagram.json');
const CONFIG_YT_PATH = path.join(__dirname, 'window-youtube.json');
const CONFIG_MAIN_PATH = path.join(__dirname, 'window-main.json');
const PROXY_PATH = path.join(__dirname, 'proxy.txt');
const DELAY_PATH = path.join(__dirname, 'time.txt');
const GEO_CACHE_PATH = path.join(__dirname, 'geo-cache.json');

const COUNTRY_LANGUAGES = {
    AU: ['en-AU', 'en'], US: ['en-US', 'en'], GB: ['en-GB', 'en'], CA: ['en-CA', 'en', 'fr-CA'],
    NZ: ['en-NZ', 'en'], DE: ['de-DE', 'de', 'en'], AT: ['de-AT', 'de', 'en'], CH: ['de-CH', 'fr-CH', 'it-CH', 'en'],
    FR: ['fr-FR', 'fr', 'en'], BE: ['fr-BE', 'nl-BE', 'en'], NL: ['nl-NL', 'nl', 'en'], ES: ['es-ES', 'es', 'en'],
    IT: ['it-IT', 'it', 'en'], PT: ['pt-PT', 'pt', 'en'], BR: ['pt-BR', 'pt', 'en'], PL: ['pl-PL', 'pl', 'en'],
    RU: ['ru-RU', 'ru', 'en'], UA: ['uk-UA', 'uk', 'ru', 'en'], JP: ['ja-JP', 'ja', 'en'], KR: ['ko-KR', 'ko', 'en'],
    IN: ['en-IN', 'hi-IN', 'en'], SG: ['en-SG', 'en', 'zh-SG'], TR: ['tr-TR', 'tr', 'en']
};

const COUNTRY_TIMEZONES = {
    AU: 'Australia/Sydney', US: 'America/New_York', GB: 'Europe/London', CA: 'America/Toronto',
    NZ: 'Pacific/Auckland', DE: 'Europe/Berlin', AT: 'Europe/Vienna', CH: 'Europe/Zurich',
    FR: 'Europe/Paris', BE: 'Europe/Brussels', NL: 'Europe/Amsterdam', ES: 'Europe/Madrid',
    IT: 'Europe/Rome', PT: 'Europe/Lisbon', BR: 'America/Sao_Paulo', PL: 'Europe/Warsaw',
    RU: 'Europe/Moscow', UA: 'Europe/Kyiv', JP: 'Asia/Tokyo', KR: 'Asia/Seoul',
    IN: 'Asia/Kolkata', SG: 'Asia/Singapore', TR: 'Europe/Istanbul'
};

// ------------------------------------------------------------------
// LOG CONSOLE (STYLE AVISO)
// ------------------------------------------------------------------
function log(type, message) {
    lastLogTimestamp = Date.now();
    const now = new Date();
    const time = now.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });

    const colors = {
        reset: '\x1b[0m',
        timeColor: '\x1b[38;2;242;143;12m',
        green: '\x1b[38;2;22;250;76m',
        cyan: '\x1b[38;2;22;231;250m',
        violet: '\x1b[38;2;198;53;242m',
        orange: '\x1b[38;2;250;208;72m',
        taskMessage: '\x1b[38;2;177;242;12m',
        red: '\x1b[38;2;255;80;80m',
        blue: '\x1b[38;2;80;140;255m',
        white: '\x1b[97m',
        magenta: '\x1b[95m'
    };

    const colorMap = {
        info: colors.cyan,
        success: colors.green,
        task: colors.green,
        warning: colors.orange,
        error: colors.red,
        captcha: colors.red,
        debug: colors.magenta,
        config: colors.white,
        proxy: colors.blue,
        cookie: colors.violet,
        youtube: colors.violet,
        ig: colors.magenta
    };

    const logType = (type || 'info').toLowerCase();
    const labelColor = colorMap[logType] || colors.cyan;
    const messageColor = logType === 'task' ? colors.taskMessage : labelColor;

    console.log(
        `${colors.timeColor}${time}${colors.reset} ` +
        `${labelColor}[${logType.toUpperCase()}]${colors.reset} ` +
        `${messageColor}${message}${colors.reset}`
    );
}

function attachConsoleForwarding(win) {
    if (!win || win.isDestroyed() || win.__consoleForwarded) return;
    win.__consoleForwarded = true;

    const winId = win.id;
    const wc = win.webContents;
    const onConsole = (_event, level, message, line, sourceId) => {
        if (win.isDestroyed() || wc.isDestroyed()) return;
        const url = wc.getURL() || '';
        if (!url.includes(PLATFORM_HOST) && !url.includes(INSTAGRAM_HOST)) return;
        const cleanMsg = String(message || '').trim();
        if (!cleanMsg || cleanMsg.includes('selfxss') || cleanMsg.includes('%cStop')) return;

        const tag = url.includes(INSTAGRAM_HOST) ? 'ig' : 'task';
        if (level >= 2) {
            log('error', `[win#${winId}] ${cleanMsg} (${sourceId || 'page'}:${line})`);
        } else {
            log(tag, `[win#${winId}] ${cleanMsg}`);
        }
    };

    wc.on('console-message', onConsole);
    win.once('closed', () => {
        try {
            if (!wc.isDestroyed()) wc.removeListener('console-message', onConsole);
        } catch {}
    });
}

// ------------------------------------------------------------------
// INJECTION RUNNER SANS OVERLAY + FERMETURE FENÊTRE SECONDAIRE IG
// ------------------------------------------------------------------
async function injectRunner(win) {
    if (!win || win.isDestroyed() || !fs.existsSync(RUNNER_SCRIPT_PATH)) return;
    const url = win.webContents.getURL() || '';
    if (!url.includes(PLATFORM_HOST) && !url.includes(INSTAGRAM_HOST)) return;

    try {
        let code = await fsPromises.readFile(RUNNER_SCRIPT_PATH, 'utf8');
        code = `window.__IG_DISABLE_OVERLAY__ = true;\nwindow.__IG_AUTO_ENABLED__ = ${automationEnabled ? 'true' : 'false'};\n${code}`;
        await win.webContents.executeJavaScript(code);
    } catch (err) {
        log('error', `Injection runner échouée : ${err.message}`);
    }
}

ipcMain.on('ig:renderer-log', (event, payload = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const id = win && !win.isDestroyed() ? win.id : 0;
    const level = payload.level || 'info';
    const message = String(payload.message || '').trim();
    if (message) log(level, `[win#${id}] ${message}`);
});

function resolveTargetSecondaryWindow(event) {
    const senderWc = event.sender;
    if (senderWc && secondaryWindowsByWcId.has(senderWc.id)) {
        const w = secondaryWindowsByWcId.get(senderWc.id);
        if (w && !w.isDestroyed() && w !== mainWindow) return w;
    }
    let win = BrowserWindow.fromWebContents(senderWc);
    if (!win && senderWc?.hostWebContents) {
        win = BrowserWindow.fromWebContents(senderWc.hostWebContents);
    }
    if (win && !win.isDestroyed() && win !== mainWindow) return win;
    return null;
}

function clearIgTimers(winId) {
    const t = igTabTimers.get(winId);
    if (!t) return;
    clearTimeout(t.returnTimer);
    clearTimeout(t.closeTimer);
    clearTimeout(t.fallbackTimer);
    igTabTimers.delete(winId);
}

ipcMain.on('ig:follow-clicked', (event, payload = {}) => {
    const igWin = resolveTargetSecondaryWindow(event);
    if (!igWin) {
        log('warning', 'ig:follow-clicked : aucune fenêtre secondaire cible trouvée');
        return;
    }

    const winId = igWin.id;
    const senderWcId = event.sender.id;
    clearIgTimers(winId);
    log('ig', `Action "${payload?.label || 'action'}" sur fenêtre #${winId} → retour ${FOLLOW_RETURN_MS}ms, fermeture ${FOLLOW_CLOSE_MS}ms`);

    const returnTimer = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && mainShow) {
            if (!mainWindow.isVisible()) mainWindow.show();
            mainWindow.focus();
        }
    }, FOLLOW_RETURN_MS);

    const closeTimer = setTimeout(() => {
        const target = (!igWin.isDestroyed() ? igWin : BrowserWindow.fromId(winId));
        if (!target || target.isDestroyed()) {
            clearIgTimers(winId);
            return;
        }
        log('ig', `Fermeture fenêtre secondaire #${winId}...`);
        try {
            target.removeAllListeners('close');
            target.close();
        } catch (err) {
            log('warning', `close() erreur sur #${winId}: ${err.message}`);
        }

        const fallbackTimer = setTimeout(() => {
            clearIgTimers(winId);
            if (!target.isDestroyed()) {
                log('warning', `Forçage destroy() sur fenêtre secondaire #${winId}`);
                target.destroy();
            }
        }, 600);

        const current = igTabTimers.get(winId);
        if (current) current.fallbackTimer = fallbackTimer;
    }, FOLLOW_CLOSE_MS);

    igTabTimers.set(winId, { returnTimer, closeTimer, fallbackTimer: null });

    igWin.once('closed', () => {
        clearIgTimers(winId);
        secondaryWindowsByWcId.delete(senderWcId);
        log('ig', `Fenêtre secondaire #${winId} fermée`);
    });
});

// ------------------------------------------------------------------
// COOKIES (pr.social + instagram.com)
// ------------------------------------------------------------------
async function injectCookiesArray(cookies, label) {
    if (!Array.isArray(cookies) || cookies.length === 0) return;
    let loaded = 0;
    for (const c of cookies) {
        try {
            const domain = c.domain || '';
            const cleanDomain = domain.replace(/^\./, '');
            if (!cleanDomain) continue;
            const base = {
                name: c.name,
                value: c.value,
                domain,
                path: c.path || '/',
                httpOnly: Boolean(c.httpOnly),
                sameSite: c.sameSite || 'unspecified'
            };
            if (c.expirationDate) base.expirationDate = c.expirationDate;
            else if (c.expires) base.expirationDate = c.expires;

            const secure = Boolean(c.secure);
            const url = `${secure ? 'https' : 'http'}://${cleanDomain}${base.path}`;
            try {
                await session.defaultSession.cookies.set({ ...base, url, secure });
                loaded++;
            } catch {
                await session.defaultSession.cookies.set({
                    ...base,
                    url: `${secure ? 'http' : 'https'}://${cleanDomain}${base.path}`,
                    secure: !secure
                });
                loaded++;
            }
        } catch {}
    }
    log('cookie', `${loaded}/${cookies.length} cookies ${label} chargés`);
}

async function loadCookiesFromFile(filePath, label) {
    try {
        if (!fs.existsSync(filePath)) return;
        const cookies = JSON.parse(await fsPromises.readFile(filePath, 'utf8'));
        await injectCookiesArray(cookies, label);
    } catch (err) {
        log('error', `Erreur cookies ${label} : ${err.message}`);
    }
}

async function saveCookiesForHost(host, filePath) {
    try {
        const all = await session.defaultSession.cookies.get({});
        const filtered = all.filter(c => (c.domain || '').includes(host) || (c.domain || '').includes(`.${host}`));
        if (!filtered.length) return;
        await fsPromises.writeFile(filePath, JSON.stringify(filtered, null, 2), 'utf8');
        log('cookie', `Cookies ${host} sauvegardés (${filtered.length})`);
    } catch (err) {
        log('error', `Erreur sauvegarde ${host} : ${err.message}`);
    }
}

async function logAndSavePlatformCookies() {
    await saveCookiesForHost(PLATFORM_HOST, COOKIES_PATH);
}

async function logAndSaveInstagramCookies() {
    await saveCookiesForHost(INSTAGRAM_HOST, IG_COOKIES_PATH);
}

// ------------------------------------------------------------------
// PROXY & GÉO
// ------------------------------------------------------------------
function extractCountryHintFromUsername(username) {
    if (!username || typeof username !== 'string') return null;
    const m = username.match(/(?:^|[-_])country[-_]([a-z]{2})(?:[-_]|$)/i);
    return m && m[1] ? m[1].toUpperCase() : null;
}

function setRendererArgSwitch(flag, value) {
    if (!value) return;
    const prefix = `--${flag}=`;
    for (let i = process.argv.length - 1; i >= 0; i--) {
        if (typeof process.argv[i] === 'string' && process.argv[i].startsWith(prefix)) {
            process.argv.splice(i, 1);
        }
    }
    process.argv.push(`${prefix}${value}`);
    app.commandLine.appendSwitch(flag, value);
}

function parseProxyLine(rawLine) {
    if (!rawLine || typeof rawLine !== 'string') return null;
    let line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return null;

    let type = 'A';
    if (/^B-\s*/i.test(line)) { type = 'B'; line = line.replace(/^B-\s*/i, '').trim(); }
    else if (/^A-\s*/i.test(line)) { type = 'A'; line = line.replace(/^A-\s*/i, '').trim(); }

    let scheme = 'http';
    let body = line;
    const sm = body.match(/^(https?|socks5h?|socks4):\/\//i);
    if (sm) { scheme = sm[1].toLowerCase(); body = body.slice(sm[0].length).trim(); }

    let host = '', port = NaN, username = '', password = '';
    if (body.includes('@')) {
        const at = body.lastIndexOf('@');
        const auth = body.slice(0, at);
        const hp = body.slice(at + 1);
        const cAuth = auth.indexOf(':');
        if (cAuth !== -1) { username = auth.slice(0, cAuth).trim(); password = auth.slice(cAuth + 1).trim(); }
        else username = auth.trim();
        const cHost = hp.lastIndexOf(':');
        if (cHost !== -1) { host = hp.slice(0, cHost).trim(); port = parseInt(hp.slice(cHost + 1).trim(), 10); }
    } else {
        const parts = body.split(':');
        if (parts.length >= 4) { host = parts[0].trim(); port = parseInt(parts[1].trim(), 10); username = parts[2].trim(); password = parts.slice(3).join(':').trim(); }
        else if (parts.length === 2) { host = parts[0].trim(); port = parseInt(parts[1].trim(), 10); }
    }
    host = host.replace(/^\[|\]$/g, '');
    if (!host || isNaN(port) || port < 1 || port > 65535) return null;
    return { ip: host, host, port, username, password, scheme, countryHint: extractCountryHintFromUsername(username), type };
}

async function resolveProxyGeo(proxyObj) {
    if (!proxyObj) { currentGeoInfo = null; return null; }
    const key = `${proxyObj.host}:${proxyObj.port}:${proxyObj.username || ''}`;
    try {
        if (fs.existsSync(GEO_CACHE_PATH)) {
            const cache = JSON.parse(fs.readFileSync(GEO_CACHE_PATH, 'utf8'));
            if (cache?.[key] && (Date.now() - cache[key].savedAt) < 12 * 3600 * 1000) {
                currentGeoInfo = cache[key];
                setRendererArgSwitch('geo-country', currentGeoInfo.country);
                setRendererArgSwitch('geo-timezone', currentGeoInfo.timezone);
                setRendererArgSwitch('geo-languages', currentGeoInfo.languages.join(','));
                return currentGeoInfo;
            }
        }
    } catch {}
    if (proxyObj.countryHint && COUNTRY_TIMEZONES[proxyObj.countryHint]) {
        const country = proxyObj.countryHint;
        const timezone = COUNTRY_TIMEZONES[country];
        const languages = COUNTRY_LANGUAGES[country] || [`en-${country}`, 'en'];
        currentGeoInfo = { country, timezone, languages, savedAt: Date.now() };
        setRendererArgSwitch('geo-country', country);
        setRendererArgSwitch('geo-timezone', timezone);
        setRendererArgSwitch('geo-languages', languages.join(','));
    }
    return currentGeoInfo;
}

async function applyProxy(index) {
    if (!aProxies.length) return;
    currentProxyIndex = index % aProxies.length;
    currentProxy = aProxies[currentProxyIndex];
    const prefix = currentProxy.scheme && currentProxy.scheme !== 'http' ? `${currentProxy.scheme}://` : 'http://';
    await session.defaultSession.setProxy({
        proxyRules: `${prefix}${currentProxy.host}:${currentProxy.port}`,
        proxyBypassRules: 'localhost'
    });
    await resolveProxyGeo(currentProxy);
    updateMenu();
    log('proxy', `Proxy A- : ${currentProxy.host}:${currentProxy.port}`);
}

async function rotateProxy(reloadPage = true) {
    if (aProxies.length <= 1) return;
    await applyProxy((currentProxyIndex + 1) % aProxies.length);
    if (reloadPage && mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
}

async function loadProxyConfig() {
    aProxies = [];
    bProxies = [];
    if (!fs.existsSync(PROXY_PATH)) {
        await session.defaultSession.setProxy({ proxyRules: 'direct://' });
        return;
    }
    const lines = (await fsPromises.readFile(PROXY_PATH, 'utf8')).split(/\r?\n/);
    for (const l of lines) {
        const p = parseProxyLine(l);
        if (!p) continue;
        if (p.type === 'B') bProxies.push(p);
        else aProxies.push(p);
    }
    if (aProxies.length) await applyProxy(0);
    else await session.defaultSession.setProxy({ proxyRules: 'direct://' });
}

// ------------------------------------------------------------------
// CONFIG FENÊTRES & MENU
// ------------------------------------------------------------------
async function loadWindowConfig() {
    try {
        if (fs.existsSync(CONFIG_YT_PATH)) savedYouTubeConfig = JSON.parse(await fsPromises.readFile(CONFIG_YT_PATH, 'utf8'));
        if (fs.existsSync(CONFIG_MAIN_PATH)) savedMainConfig = JSON.parse(await fsPromises.readFile(CONFIG_MAIN_PATH, 'utf8'));
    } catch {}
}

async function loadWaitDelay() {
    try {
        if (!fs.existsSync(DELAY_PATH)) return;
        const n = parseInt((await fsPromises.readFile(DELAY_PATH, 'utf8')).trim(), 10);
        if (!isNaN(n) && n >= 0) waitDelayAfterWatch = n;
    } catch {}
}

async function saveMainWindowConfig() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    savedMainConfig = { ...mainWindow.getBounds(), maximized: mainWindow.isMaximized() };
    await fsPromises.writeFile(CONFIG_MAIN_PATH, JSON.stringify(savedMainConfig, null, 2));
    log('config', 'Position principale sauvegardée');
}

async function saveYouTubeWindowConfig() {
    const target = (youtubeDirectWindow && !youtubeDirectWindow.isDestroyed())
        ? youtubeDirectWindow
        : ((youtubeWindow && !youtubeWindow.isDestroyed()) ? youtubeWindow : null);
    if (!target) return;
    savedYouTubeConfig = { ...target.getBounds(), maximized: target.isMaximized() };
    await fsPromises.writeFile(CONFIG_YT_PATH, JSON.stringify(savedYouTubeConfig, null, 2));
    log('config', 'Position secondaire sauvegardée');
}

function attachContextMenu(win) {
    if (!win || win.isDestroyed() || win.__ctxAttached) return;
    win.__ctxAttached = true;
    win.webContents.on('context-menu', (_e, params) => {
        Menu.buildFromTemplate([
            { label: '🔍 Inspecter', click: () => win.webContents.inspectElement(params.x, params.y) },
            { label: '🔄 Actualiser', click: () => win.webContents.reload() },
            {
                label: win.webContents.isDevToolsOpened() ? '❌ Fermer DevTools' : '🔧 DevTools',
                click: () => win.webContents.isDevToolsOpened() ? win.webContents.closeDevTools() : win.webContents.openDevTools({ mode: 'detach' })
            }
        ]).popup({ window: win });
    });
}

function toggleAutomation() {
    automationEnabled = !automationEnabled;
    updateMenu();
    log('info', `Automatisation ${automationEnabled ? 'ACTIVÉE' : 'EN PAUSE'}`);
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
            win.webContents.executeJavaScript(`window.__IG_AUTO_ENABLED__ = ${automationEnabled ? 'true' : 'false'};`).catch(() => {});
        }
    }
}

function updateMenu() {
    const geo = currentGeoInfo ? ` (${currentGeoInfo.country}/${currentGeoInfo.timezone})` : '';
    const modeLabel = MANUAL_MODE ? `MODE ${mode} [MANUEL]` : `MODE ${mode} [${automationEnabled ? 'AUTO' : 'PAUSE'}]`;
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: `🤖 ${instanceName} — ${modeLabel}${geo}`, enabled: false },
        { label: `Proxy: ${currentProxy ? `${currentProxy.host}:${currentProxy.port}` : 'Direct'}`, enabled: false },
        {
            label: 'Actions',
            submenu: [
                { label: automationEnabled ? 'Pause automatisation' : 'Reprendre automatisation', click: toggleAutomation },
                { label: 'Changer de proxy (Ctrl+P)', accelerator: 'Ctrl+P', click: () => rotateProxy(true) },
                { label: `Sauvegarder cookies ${PLATFORM_HOST}`, click: logAndSavePlatformCookies },
                { label: `Sauvegarder cookies ${INSTAGRAM_HOST}`, click: logAndSaveInstagramCookies },
                { label: 'Sauvegarder fenêtre principale', click: saveMainWindowConfig },
                { label: 'Sauvegarder fenêtre secondaire', click: saveYouTubeWindowConfig },
                { type: 'separator' },
                { role: 'quit', label: 'Quitter' }
            ]
        }
    ]));
}

function registerSecondaryWindow(win) {
    if (!win || win.isDestroyed() || win === mainWindow) return;
    secondaryWindowsByWcId.set(win.webContents.id, win);
    const chromeUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    win.webContents.setUserAgent(chromeUA);
    attachContextMenu(win);
    attachConsoleForwarding(win);
    win.webContents.on('did-finish-load', async () => {
        attachContextMenu(win);
        attachConsoleForwarding(win);
        const url = win.webContents.getURL() || '';
        if (url.includes(INSTAGRAM_HOST)) await logAndSaveInstagramCookies();
        await injectRunner(win);
    });
    win.on('closed', () => {
        secondaryWindowsByWcId.delete(win.webContents.id);
        clearIgTimers(win.id);
        if (youtubeWindow === win) youtubeWindow = null;
        if (youtubeDirectWindow === win) {
            youtubeDirectWindow = null;
            if (onlyYoutubeMode) app.quit();
        }
    });
}

function openYoutubeDirect(youtubeUrl) {
    if (youtubeDirectWindow && !youtubeDirectWindow.isDestroyed()) {
        youtubeDirectWindow.loadURL(youtubeUrl);
        if (youtubeShow) youtubeDirectWindow.focus();
        return;
    }

    youtubeDirectWindow = new BrowserWindow({
        width: 1280,
        height: 720,
        show: youtubeShow,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            preload: path.join(__dirname, 'preload.js')
        }
    });

    if (savedYouTubeConfig) {
        try {
            if (savedYouTubeConfig.maximized) youtubeDirectWindow.maximize();
            else youtubeDirectWindow.setBounds(savedYouTubeConfig);
        } catch {
            youtubeDirectWindow.center();
        }
    } else {
        youtubeDirectWindow.center();
    }

    registerSecondaryWindow(youtubeDirectWindow);
    youtubeDirectWindow.loadURL(youtubeUrl);
    resetYoutubeTimeout();
}

function resetYoutubeTimeout() {
    if (youtubeForceCloseTimeout) {
        clearTimeout(youtubeForceCloseTimeout);
        youtubeForceCloseTimeout = null;
    }
    if (MANUAL_MODE || !youtubeDirectWindow || youtubeDirectWindow.isDestroyed()) return;
    youtubeForceCloseTimeout = setTimeout(() => {
        if (youtubeDirectWindow && !youtubeDirectWindow.isDestroyed()) {
            youtubeDirectWindow.close();
        }
    }, MAX_TIME_IN_YOUTUBE);
}

async function createWindow() {
    await loadWindowConfig();
    await loadCookiesFromFile(COOKIES_PATH, PLATFORM_HOST);
    await loadCookiesFromFile(IG_COOKIES_PATH, INSTAGRAM_HOST);

    if (onlyYoutubeMode) {
        openYoutubeDirect(YOUTUBE_HOME);
        return;
    }

    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        show: mainShow,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: false,
            preload: path.join(__dirname, 'preload.js')
        }
    });

    if (savedMainConfig) {
        try {
            if (savedMainConfig.maximized) mainWindow.maximize();
            else mainWindow.setBounds(savedMainConfig);
        } catch {}
    }

    attachContextMenu(mainWindow);
    attachConsoleForwarding(mainWindow);
    mainWindow.loadURL(TARGET_URL);

    mainWindow.webContents.on('did-finish-load', async () => {
        attachContextMenu(mainWindow);
        attachConsoleForwarding(mainWindow);
        freezeReloadInProgress = false;
        const url = mainWindow.webContents.getURL() || '';
        if (url.includes(PLATFORM_HOST)) await logAndSavePlatformCookies();
        if (url.includes(INSTAGRAM_HOST)) await logAndSaveInstagramCookies();
        await injectRunner(mainWindow);
    });

    mainWindow.webContents.setWindowOpenHandler(() => ({
        action: 'allow',
        overrideBrowserWindowOptions: {
            width: 1280,
            height: 720,
            show: youtubeShow,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                sandbox: false,
                preload: path.join(__dirname, 'preload.js')
            }
        }
    }));

    app.on('browser-window-created', (_event, win) => {
        if (win !== mainWindow) {
            youtubeWindow = win;
            registerSecondaryWindow(win);
        }
    });
}

function startInactivityWatcher() {
    if (inactivityWatcherInterval) return;
    inactivityWatcherInterval = setInterval(() => {
        if (!automationEnabled || freezeReloadInProgress) return;
        const idleSec = Math.floor((Date.now() - lastLogTimestamp) / 1000);
        if (idleSec >= 120 && mainWindow && !mainWindow.isDestroyed()) {
            freezeReloadInProgress = true;
            log('warning', `Inactivité ${idleSec}s → rechargement ${TARGET_URL}`);
            mainWindow.reload();
        }
    }, 15000);
}

app.on('login', (_event, _webContents, _request, authInfo, callback) => {
    if (currentProxy && authInfo.isProxy && currentProxy.username) {
        callback(currentProxy.username, currentProxy.password || '');
    }
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.whenReady().then(async () => {
    updateMenu();
    await loadProxyConfig();
    await loadWaitDelay();
    await createWindow();
    startInactivityWatcher();
    log(
        'info',
        `Mode ${mode} (${MANUAL_MODE ? 'MANUEL' : 'AUTO'}) → ${TARGET_URL} ` +
        `[mainShow=${mainShow}, secShow=${youtubeShow}, onlySec=${onlyYoutubeMode}]`
    );
});