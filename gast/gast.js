"use strict";
const $ = id => document.getElementById(id);
const show = (id, on = true) => { $(id).hidden = !on; };
const LK = window.LivekitClient;

// ---- Link lesen: alles steht hinter dem #, das nie an einen Server geht ----
// Danach verschwindet es aus der Adresszeile (bleibt nur für dieses Browser-Fenster gemerkt, damit Neuladen geht).
if (location.hash.length > 1) { try { sessionStorage.setItem("sp-gast", location.hash.slice(1)); } catch (e) {} history.replaceState(null, "", location.pathname); }
let gemerkt = ""; try { gemerkt = sessionStorage.getItem("sp-gast") || ""; } catch (e) {}
const q = new URLSearchParams(gemerkt);
const URL_ = q.get("u"), TOKEN = q.get("t"), NAME = (q.get("n") || "").trim();
const ERLAUBT = /^wss:\/\/[a-z0-9.-]+\.livekit\.cloud$/i.test(URL_ || "") || /^ws:\/\/(127\.0\.0\.1|localhost):7880$/.test(URL_ || "");
const RAUM = TOKEN ? TOKEN.split(".")[2].slice(0, 16) : "x";      // Kennung für den lokalen Mitschnitt dieses Links

// ---- Lokaler Mitschnitt: Stücke in der Datenbank des Browsers, damit nichts verloren geht ----
const Speicher = {
  db: null,
  open() {
    return new Promise((ok, no) => {
      const r = indexedDB.open("sp-gast", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("stuecke", { autoIncrement: true }).createIndex("raum", "raum");
      r.onsuccess = () => { this.db = r.result; ok(); };
      r.onerror = () => no(r.error);
    });
  },
  add(buf) {
    return new Promise((ok, no) => {
      const t = this.db.transaction("stuecke", "readwrite");
      t.objectStore("stuecke").add({ raum: RAUM, pcm: new Blob([buf]) });
      t.oncomplete = ok; t.onerror = () => no(t.error);
    });
  },
  all() {
    return new Promise((ok, no) => {
      const out = [];
      const c = this.db.transaction("stuecke").objectStore("stuecke").index("raum").openCursor(IDBKeyRange.only(RAUM));
      c.onsuccess = () => { const k = c.result; if (k) { out.push(k.value.pcm); k.continue(); } else ok(out); };
      c.onerror = () => no(c.error);
    });
  },
  clear() {
    return new Promise((ok, no) => {
      const t = this.db.transaction("stuecke", "readwrite");
      const c = t.objectStore("stuecke").index("raum").openCursor(IDBKeyRange.only(RAUM));
      c.onsuccess = () => { const k = c.result; if (k) { k.delete(); k.continue(); } };
      t.oncomplete = ok; t.onerror = () => no(t.error);
    });
  },
};

function wavKopf(bytes, rate) {
  const b = new ArrayBuffer(44), v = new DataView(b), s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + bytes, true); s(8, "WAVE"); s(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, bytes, true);
  return b;
}


let ctx, werk, quelle, strom, raum, spur, rate = 48000, frames = 0, schreibt = Promise.resolve(), nimmtAuf = false, stumm = false, wach = null;

// Wellenformen wie in der App: gespiegelt, neuester Wert rechts, nach links verblassend.
const wellen = [[], []];          // 0 = die beiden (was du hörst), 1 = du
const hoerer = [];                // Analyser je Tonspur der beiden
function zeichne() {
  const stil = getComputedStyle(document.documentElement);
  const farben = [stil.getPropertyValue("--accent").trim(), stumm ? stil.getPropertyValue("--track").trim() : stil.getPropertyValue("--ink").trim()];
  for (let k = 0; k < 2; k++) {
    const c = $("welle" + k); if (!c || !c.offsetWidth) continue;
    const dpr = window.devicePixelRatio || 1, w = c.offsetWidth, h = c.offsetHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const v = wellen[k], n = 200, schritt = w / (n - 1), mitte = h / 2 + 8, hoch = h / 2 - 12;
    if (v.length < 2) continue;
    const punkte = []; for (let i = 0; i < v.length; i++) punkte.push([w - (v.length - 1 - i) * schritt, Math.max(1, v[i] * hoch)]);
    g.beginPath(); g.moveTo(punkte[0][0], mitte - punkte[0][1]);
    for (let i = 1; i < punkte.length; i++) { const a = punkte[i - 1], b = punkte[i], mx = (a[0] + b[0]) / 2; g.quadraticCurveTo(a[0], mitte - a[1], mx, mitte - (a[1] + b[1]) / 2); }
    g.lineTo(w, mitte - punkte[punkte.length - 1][1]); g.lineTo(w, mitte + punkte[punkte.length - 1][1]);
    for (let i = punkte.length - 1; i > 0; i--) { const a = punkte[i], b = punkte[i - 1], mx = (a[0] + b[0]) / 2; g.quadraticCurveTo(a[0], mitte + a[1], mx, mitte + (a[1] + b[1]) / 2); }
    g.closePath();
    const verlauf = g.createLinearGradient(0, 0, w, 0); verlauf.addColorStop(0, "transparent"); verlauf.addColorStop(.5, farben[k]);
    g.fillStyle = verlauf; g.fill();
  }
}
function messe() {
  let laut = 0;
  for (const an of hoerer) { const d = new Float32Array(an.fftSize); an.getFloatTimeDomainData(d); for (const x of d) laut = Math.max(laut, Math.abs(x)); }
  const db = laut > 0 ? 20 * Math.log10(laut) : -90;
  wellen[0].push(Math.pow(Math.max(0, Math.min(1, (db + 55) / 55)), 1.6));
  wellen[1].push(Math.pow(Math.max(0, Math.min(1, (letzter + 55) / 55)), 1.6)); letzter = -90;
  for (const v of wellen) if (v.length > 200) v.splice(0, v.length - 200);
  zeichne();
}
let letzter = -90, takt = null;

function pegel(p) {
  const db = p > 0 ? 20 * Math.log10(p) : -90, w = Math.max(0, Math.min(100, (db + 55) / 55 * 100));
  $("pegel0").style.width = w + "%"; $("pegel1").style.width = (stumm ? 0 : w) + "%";
  letzter = Math.max(letzter, stumm ? -90 : db);
}

async function mikrofon(id) {
  if (strom) strom.getTracks().forEach(t => t.stop());
  strom = await navigator.mediaDevices.getUserMedia({ audio: {
    deviceId: id ? { exact: id } : undefined, channelCount: 1, sampleRate: 48000,
    echoCancellation: !$("ok3").checked, noiseSuppression: false, autoGainControl: false } });
  if (!ctx) {
    ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    await ctx.audioWorklet.addModule("mitschnitt.js");
    werk = new AudioWorkletNode(ctx, "mitschnitt", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
    werk.port.onmessage = e => {
      if (e.data.peak !== undefined) pegel(e.data.peak);
      if (e.data.pcm && nimmtAuf) { frames += e.data.pcm.byteLength / 2; schreibt = schreibt.then(() => Speicher.add(e.data.pcm)).catch(() => {}); zeigeMitschnitt(); }
    };
  }
  rate = ctx.sampleRate;
  if (quelle) quelle.disconnect();
  quelle = ctx.createMediaStreamSource(strom);
  quelle.connect(werk);
  if (ctx.state !== "running") await ctx.resume();
  const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput");
  const now = strom.getAudioTracks()[0].getSettings().deviceId;
  $("geraet").innerHTML = "";
  for (const d of list) { const o = document.createElement("option"); o.value = d.deviceId; o.textContent = d.label || "Mikrofon"; o.selected = d.deviceId === now; $("geraet").append(o); }
}

function zeit(s) { const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ":" + String(r).padStart(2, "0"); }
function zeigeMitschnitt() { $("mitschnitt").textContent = "Mitschnitt " + zeit(frames / rate); }
function pruefe() { $("los").disabled = !($("ok1").checked && $("ok2").checked && strom); }

async function beitreten() {
  $("los").disabled = true; $("fehler").textContent = "";
  try {
    await mikrofon($("geraet").value);                       // mit der Kopfhörer-Angabe von jetzt
    raum = new LK.Room({ adaptiveStream: false, dynacast: false });
    raum.on(LK.RoomEvent.TrackSubscribed, track => {
      if (track.kind !== "audio") return;
      const a = track.attach(); a.hidden = true; document.body.append(a);
      try { const an = ctx.createAnalyser(); an.fftSize = 2048; ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack])).connect(an); an.spur = track.sid; hoerer.push(an); } catch (e) {}
    });
    raum.on(LK.RoomEvent.TrackUnsubscribed, track => { track.detach().forEach(e => e.remove()); const i = hoerer.findIndex(h => h.spur === track.sid); if (i >= 0) hoerer.splice(i, 1); });
    raum.on(LK.RoomEvent.ParticipantConnected, lage);
    raum.on(LK.RoomEvent.ParticipantDisconnected, lage);
    raum.on(LK.RoomEvent.Reconnecting, () => { $("stand").textContent = "Verbindung wackelt, verbinde neu …"; $("punkt").className = "dot"; });
    raum.on(LK.RoomEvent.Reconnected, lage);
    raum.on(LK.RoomEvent.Disconnected, () => { if (!$("drin").hidden) { $("stand").textContent = "Verbindung getrennt. Lade die Seite neu, um wieder beizutreten."; $("punkt").className = "dot"; } });
    raum.on(LK.RoomEvent.DataReceived, (bytes, wer, art, thema) => {
      if (thema !== "stand") return;
      try { stand = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { return; }
      if (stand.ende) { beenden(); return; }      // die beiden haben den Raum geschlossen
      lage();
    });
    await raum.connect(URL_, TOKEN);
    const pub = await raum.localParticipant.publishTrack(strom.getAudioTracks()[0],
      { audioPreset: LK.AudioPresets.musicHighQuality, dtx: false, red: true, source: LK.Track.Source.Microphone });
    spur = pub.track;
    await raum.startAudio();
    frames = 0; await Speicher.clear(); nimmtAuf = true;
    try { wach = await navigator.wakeLock.request("screen"); } catch (e) {}
    show("vorher", false); show("drin"); lage();
    if (NAME) $("ich").textContent = NAME;
    takt = setInterval(messe, 50);
    window.onbeforeunload = e => { e.preventDefault(); e.returnValue = ""; };
  } catch (e) {
    $("fehler").textContent = "Das hat nicht geklappt: " + (e && e.message ? e.message : e);
    $("los").disabled = false;
  }
}

let stand = null;
function lage() {
  if (!raum || $("drin").hidden) return;
  const da = raum.remoteParticipants.size > 0, rec = da && stand && stand.rec;
  $("punkt").className = "dot " + (rec ? "rec" : da ? "on" : "");
  $("stand").textContent = rec ? "Aufnahme läuft" : da ? "Verbunden, ihr hört euch" : "Warte auf die beiden …";
  show("uhr", !!rec); if (rec) $("uhr").textContent = zeit(stand.t);
  $("titel").textContent = stand && stand.titel ? stand.titel : "";
  $("hinweis").textContent = rec ? "Alles, was du sagst, ist jetzt in der Folge." : da ? "Die Aufnahme läuft noch nicht. Ihr könnt euch schon unterhalten." : "Sobald die beiden da sind, hört ihr euch.";
}

async function verlassen() {
  if (!confirm("Gespräch wirklich verlassen?")) return;
  await beenden();
}

let beendet = false;
async function beenden() {
  if (beendet) return; beendet = true;
  nimmtAuf = false;
  try { await raum.disconnect(); } catch (e) {}
  if (strom) strom.getTracks().forEach(t => t.stop());
  if (wach) try { wach.release(); } catch (e) {}
  if (takt) clearInterval(takt);
  await schreibt;
  show("drin", false); danach();
}

async function danach() {
  const teile = await Speicher.all();
  const bytes = teile.reduce((s, b) => s + b.size, 0);
  show("nachher");
  if (!bytes) { $("groesse").textContent = "Es wurde nichts aufgenommen."; $("sichern").disabled = true; return; }
  $("groesse").textContent = "Länge " + zeit(bytes / 2 / rate) + ", etwa " + Math.max(1, Math.round(bytes / 1e6)) + " MB.";
  $("sichern").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([wavKopf(bytes, rate), ...teile], { type: "audio/wav" }));
    const jetzt = new Date();
    a.download = (NAME || "Gast") + " – Tonspur " + String(jetzt.getHours()).padStart(2, "0") + "-" + String(jetzt.getMinutes()).padStart(2, "0") + ".wav";
    a.click();
    $("gesichert").textContent = "Die Datei liegt jetzt in deinem Download-Ordner. Wenn sie bei den beiden angekommen ist, kannst du sie hier löschen.";
    show("loeschen"); window.onbeforeunload = null;
    if ($("wieder")) { $("wieder").disabled = false; $("gesichert").textContent = "Gesichert. Du kannst jetzt wieder beitreten; der neue Teil wird eine zweite Datei."; show("loeschen", false); }
  };
  $("loeschen").onclick = async () => { if (confirm("Die Aufnahme von diesem Gerät löschen?")) { await Speicher.clear(); $("gesichert").textContent = "Gelöscht."; $("sichern").disabled = true; show("loeschen", false); } };
}

(async function start() {
  if (!URL_ || !TOKEN || !LK || !ERLAUBT || TOKEN.split(".").length !== 3) { show("kaputt"); return; }   // nur zu LiveKit, nirgendwohin sonst
  if (NAME) $("hallo").textContent = "Schön, dass du dabei bist, " + NAME;
  await Speicher.open();
  // Liegt von diesem Link noch ein Mitschnitt hier (Seite neu geladen, Browser abgestürzt)? Dann erst sichern lassen.
  const alt = await Speicher.all();
  if (alt.length) { $("gesichert").textContent = "Von vorhin liegt noch eine Aufnahme auf diesem Gerät."; danach(); const b = document.createElement("button"); b.id = "wieder"; b.textContent = "Wieder beitreten"; b.disabled = true; b.title = "Erst die Tonspur sichern, dann geht es weiter.";
    b.onclick = async () => { await Speicher.clear(); location.reload(); }; $("nachher").append(b); return; }
  show("vorher");
  ["ok1", "ok2", "ok3"].forEach(i => $(i).onchange = pruefe);
  $("mikro").onclick = async () => {
    try { await mikrofon(); show("wahl"); $("mikro").hidden = true; $("mikrotext").textContent = "Mikrofon ist bereit."; pruefe(); }
    catch (e) { $("mikrotext").textContent = "Der Browser gibt das Mikrofon nicht frei. Erlaube es in der Adresszeile und lade die Seite neu."; $("mikrotext").className = "soft warn"; }
  };
  $("geraet").onchange = () => mikrofon($("geraet").value).catch(() => {});
  $("los").onclick = beitreten;
  $("ende").onclick = verlassen;
  $("stumm").onclick = async () => { stumm = !stumm; if (werk) werk.port.postMessage({ stumm }); if (spur) { stumm ? await spur.mute() : await spur.unmute(); } $("stumm").textContent = stumm ? "Stumm · wieder einschalten" : "Stumm schalten"; $("stumm").classList.toggle("an", stumm); };
  $("hand").onclick = () => { if (raum) raum.localParticipant.publishData(new TextEncoder().encode("hand"), { reliable: true, topic: "gast" }); $("hand").textContent = "Gemeldet"; setTimeout(() => $("hand").textContent = "Ich will was sagen", 4000); };
})();
