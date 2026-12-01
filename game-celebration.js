(() => {
  "use strict";
  let audioContext = null;
  function prepareAudio() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioContext) audioContext = new AudioCtx();
      if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
    } catch (_) {}
  }
  function playApplause() {
    try {
      if (!audioContext) return;
      if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
      const ctx = audioContext;
      const now = ctx.currentTime;
      const duration = 1.9;
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.linearRampToValueAtTime(0.42, now + 0.08);
      master.gain.setValueAtTime(0.34, now + 1.35);
      master.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      master.connect(ctx.destination);
      const count = 76;
      for (let i = 0; i < count; i++) {
        const start = now + Math.random() * 1.65;
        const length = 0.025 + Math.random() * 0.045;
        const samples = Math.ceil(ctx.sampleRate * length);
        const buffer = ctx.createBuffer(1, samples, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let j = 0; j < samples; j++) {
          const fade = Math.min(1, j / 5, (samples - j) / 8);
          data[j] = (Math.random() * 2 - 1) * fade;
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 850 + Math.random() * 1550;
        filter.Q.value = 0.65 + Math.random() * 0.7;
        const gain = ctx.createGain();
        const volume = 0.12 + Math.random() * 0.28;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(volume, start + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
        source.connect(filter);
        filter.connect(gain);
        gain.connect(master);
        source.start(start);
        source.stop(start + length + 0.01);
      }
    } catch (error) {
      console.warn("Celebration audio unavailable:", error);
    }
  }
  function celebrate(options = {}) {
    const title = options.title || "رقم قياسي جديد!";
    const subtitle = options.subtitle || "أحسنت! لقد حطّمت أفضل نتيجة لك.";
    const style = document.createElement("style");
    style.textContent = `
      #kadri-record-celebration{position:fixed;inset:0;z-index:99999;pointer-events:none;overflow:hidden;display:flex;align-items:center;justify-content:center;font-family:Tahoma,Arial,sans-serif}
      #kadri-record-celebration .kr-shade{position:absolute;inset:0;background:rgba(15,23,42,.18);animation:krFade .35s ease-out}
      #kadri-record-celebration .kr-message{position:relative;margin:20px;padding:25px 28px;max-width:min(90vw,460px);text-align:center;border:2px solid #fbbf24;border-radius:24px;background:linear-gradient(135deg,#fff 0%,#fef3c7 100%);box-shadow:0 18px 60px rgba(15,23,42,.28);animation:krPop .55s cubic-bezier(.2,1.5,.4,1);color:#78350f}
      #kadri-record-celebration .kr-trophy{font-size:58px;line-height:1.2;margin-bottom:8px}
      #kadri-record-celebration .kr-title{font-size:clamp(25px,6vw,36px);font-weight:900;margin:0 0 9px;color:#b45309}
      #kadri-record-celebration .kr-subtitle{font-size:16px;line-height:1.7;font-weight:700;margin:0;color:#854d0e}
      #kadri-record-celebration .kr-confetti{position:absolute;top:-18px;width:10px;height:15px;border-radius:2px;opacity:.95;animation:krFall var(--dur) linear var(--delay) forwards;transform:rotate(var(--rot))}
      @keyframes krFall{to{transform:translate3d(var(--drift),110vh,0) rotate(var(--spin));opacity:.9}}
      @keyframes krPop{0%{transform:scale(.45) rotate(-7deg);opacity:0}100%{transform:scale(1) rotate(0);opacity:1}}
      @keyframes krFade{from{opacity:0}to{opacity:1}}
      @media(prefers-reduced-motion:reduce){#kadri-record-celebration .kr-confetti{animation-duration:1s}#kadri-record-celebration .kr-message{animation:none}}
    `;
    document.head.appendChild(style);
    document.getElementById("kadri-record-celebration")?.remove();
    const overlay = document.createElement("div");
    overlay.id = "kadri-record-celebration";
    overlay.innerHTML = '<div class="kr-shade"></div><div class="kr-message" role="status" aria-live="polite"><div class="kr-trophy">🏆🎉</div><h2 class="kr-title"></h2><p class="kr-subtitle"></p></div>';
    overlay.querySelector(".kr-title").textContent = title;
    overlay.querySelector(".kr-subtitle").textContent = subtitle;
    const colors = ["#ef4444","#f59e0b","#22c55e","#3b82f6","#a855f7","#ec4899","#06b6d4"];
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      for (let i = 0; i < 64; i++) {
        const piece = document.createElement("i");
        piece.className = "kr-confetti";
        piece.style.left = (Math.random() * 100) + "%";
        piece.style.background = colors[i % colors.length];
        piece.style.setProperty("--dur", (2.1 + Math.random() * 1.7) + "s");
        piece.style.setProperty("--delay", (Math.random() * 0.65) + "s");
        piece.style.setProperty("--rot", (Math.random() * 180) + "deg");
        piece.style.setProperty("--spin", (360 + Math.random() * 900) + "deg");
        piece.style.setProperty("--drift", ((Math.random() - 0.5) * 180) + "px");
        overlay.appendChild(piece);
      }
    }
    document.body.appendChild(overlay);
    playApplause();
    try { if (navigator.vibrate) navigator.vibrate([80, 45, 110]); } catch (_) {}
    window.setTimeout(() => {
      overlay.remove();
      style.remove();
    }, 4300);
  }
  window.KadriGameEffects = { prepareAudio, celebrate };
})();