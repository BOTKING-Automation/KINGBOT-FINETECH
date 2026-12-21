/* KINGBOT FINETECH — low-cost, accessible snowfall for the public landing hero. */
(() => {
  "use strict";

  const host = document.querySelector(".kb-christmas-atmosphere");
  const canvas = host?.querySelector(".kb-christmas-snow");
  const energyCanvas = host?.querySelector(".kb-christmas-energy");
  if (!host || !canvas) return;

  const context = canvas.getContext("2d", { alpha: true });
  const energyContext = energyCanvas?.getContext("2d", { alpha: true }) || null;
  if (!context) return;

  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let flakes = [];
  let animationFrame = 0;
  let lastFrame = 0;
  let isVisible = true;
  let reducedMotion = motionPreference.matches;
  const frameInterval = 1000 / 30;

  const makeFlake = (randomY = true) => ({
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -8,
    radius: 0.9 + Math.random() * 2.7,
    speed: 0.38 + Math.random() * 0.96,
    drift: 0.12 + Math.random() * 0.5,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.48 + Math.random() * 0.48
  });

  function paintSnow(time = 0, animate = false) {
    context.clearRect(0, 0, width, height);
    const step = animate ? Math.min(2, Math.max(0.5, (time - lastFrame) / 16.67 || 1)) : 0;

    for (const flake of flakes) {
      if (animate) {
        flake.y += flake.speed * step;
        flake.x += Math.sin(time * 0.00042 + flake.phase) * flake.drift * step;

        if (flake.y > height + 8) {
          flake.y = -8;
          flake.x = Math.random() * width;
        }
        if (flake.x < -8) flake.x = width + 8;
        if (flake.x > width + 8) flake.x = -8;
      }

      context.beginPath();
      context.arc(flake.x, flake.y, flake.radius, 0, Math.PI * 2);
      context.fillStyle = "rgba(255,255,255," + flake.alpha + ")";
      context.shadowBlur = flake.radius > 2.4 ? 10 : flake.radius > 1.5 ? 7 : 4;
      context.shadowColor = "rgba(255,255,255,.98)";
      context.fill();
    }

    context.shadowBlur = 0;
  }

  function paintEnergy(time = 2400) {
    if (!energyContext || !energyCanvas) return;

    const ctx = energyContext;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const streams = [
      { color: "#31dcf4", secondary: "#8d78ff", base: 0.22, amplitude: 0.105, phase: 0.4, speed: 0.000105, width: 2.6 },
      { color: "#8b72ff", secondary: "#44d7e6", base: 0.43, amplitude: 0.075, phase: 2.1, speed: 0.000082, width: 2.1 },
      { color: "#38e0b0", secondary: "#50baff", base: 0.69, amplitude: 0.085, phase: 4.0, speed: 0.000092, width: 2.3 },
      { color: "#e47dff", secondary: "#62caff", base: 0.84, amplitude: 0.045, phase: 1.1, speed: 0.00012, width: 1.5 }
    ];

    function pointOnCurve(t, p0, p1, p2, p3) {
      const u = 1 - t;
      const uu = u * u;
      const tt = t * t;
      return {
        x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + tt * t * p3.x,
        y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + tt * t * p3.y
      };
    }

    streams.forEach((stream, index) => {
      const wave = Math.sin(time * 0.00022 + stream.phase) * height * 0.018;
      const p0 = { x: -width * 0.08, y: height * stream.base + wave };
      const p1 = { x: width * 0.24, y: height * (stream.base - stream.amplitude) - wave * 0.45 };
      const p2 = { x: width * 0.68, y: height * (stream.base + stream.amplitude) + wave * 0.6 };
      const p3 = { x: width * 1.08, y: height * stream.base - wave * 0.25 };

      const path = () => {
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
      };

      const shimmer = 0.55 + (Math.sin(time * 0.0011 + stream.phase) + 1) * 0.16;
      const gradient = ctx.createLinearGradient(0, 0, width, height * 0.12);
      gradient.addColorStop(0, "rgba(30,210,255,0)");
      gradient.addColorStop(0.24, stream.color);
      gradient.addColorStop(0.53, stream.secondary);
      gradient.addColorStop(0.78, stream.color);
      gradient.addColorStop(1, "rgba(30,210,255,0)");

      ctx.globalAlpha = 0.34 * shimmer;
      ctx.strokeStyle = gradient;
      ctx.lineWidth = stream.width * 11;
      ctx.shadowColor = stream.color;
      ctx.shadowBlur = 34;
      path();
      ctx.stroke();

      ctx.globalAlpha = 0.70 * shimmer;
      ctx.lineWidth = stream.width * 3.2;
      ctx.shadowBlur = 19;
      path();
      ctx.stroke();

      ctx.globalAlpha = 0.96 * shimmer;
      ctx.strokeStyle = "rgba(214,248,255,.82)";
      ctx.lineWidth = Math.max(0.9, stream.width * 0.62);
      ctx.shadowColor = stream.secondary;
      ctx.shadowBlur = 13;
      path();
      ctx.stroke();

      for (let pulse = 0; pulse < 3; pulse += 1) {
        const travel = (time * stream.speed + stream.phase * 0.11 + pulse * 0.34) % 1;
        const point = pointOnCurve(travel, p0, p1, p2, p3);
        const radius = 3.2 + Math.sin(time * 0.002 + pulse + index) * 1.0;

        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius * 5.4, 0, Math.PI * 2);
        ctx.fillStyle = stream.color;
        ctx.shadowColor = stream.color;
        ctx.shadowBlur = 25;
        ctx.fill();

        ctx.globalAlpha = 0.98;
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = "#f4fdff";
        ctx.shadowColor = "#ffffff";
        ctx.shadowBlur = 16;
        ctx.fill();
      }

      for (let spark = 0; spark < 3; spark += 1) {
        const travel = (time * (stream.speed * 0.55) + stream.phase * 0.17 + spark * 0.19) % 1;
        const point = pointOnCurve(travel, p0, p1, p2, p3);
        ctx.globalAlpha = 0.3 + 0.35 * (0.5 + 0.5 * Math.sin(time * 0.002 + spark + index));
        ctx.beginPath();
        ctx.arc(point.x, point.y, 1 + (spark % 3) * 0.45, 0, Math.PI * 2);
        ctx.fillStyle = stream.secondary;
        ctx.shadowColor = stream.secondary;
        ctx.shadowBlur = 10;
        ctx.fill();
      }
    });

    ctx.restore();
  }

  function animate(time) {
    animationFrame = 0;
    if (document.hidden || !isVisible || reducedMotion) return;
    if (lastFrame && time - lastFrame < frameInterval) {
      animationFrame = window.requestAnimationFrame(animate);
      return;
    }
    paintEnergy(time);
    paintSnow(time, true);
    lastFrame = time;
    animationFrame = window.requestAnimationFrame(animate);
  }

  function stop() {
    if (animationFrame) window.cancelAnimationFrame(animationFrame);
    animationFrame = 0;
  }

  function start() {
    if (animationFrame || document.hidden || !isVisible || reducedMotion) return;
    lastFrame = 0;
    animationFrame = window.requestAnimationFrame(animate);
  }

  function resize() {
    const bounds = host.getBoundingClientRect();
    width = Math.max(1, bounds.width);
    height = Math.max(1, bounds.height);
    const pixelCap = window.innerWidth <= 720 ? 1 : 1.25;
    pixelRatio = Math.min(window.devicePixelRatio || 1, pixelCap);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    if (energyCanvas && energyContext) {
      energyCanvas.width = Math.round(width * pixelRatio);
      energyCanvas.height = Math.round(height * pixelRatio);
      energyContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    }

    const count = Math.min(145, Math.max(48, Math.round((width * height) / 10500)));
    flakes = Array.from({ length: count }, () => makeFlake());
    paintEnergy(2400);
    paintSnow(0, false);
    if (reducedMotion) stop();
    else start();
  }

  function updateMotionPreference(event) {
    reducedMotion = event.matches;
    stop();
    paintEnergy(2400);
    paintSnow(0, false);
    if (!reducedMotion) start();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else start();
  });
  window.addEventListener("resize", resize, { passive: true });

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(resize);
    observer.observe(host);
  }

  if (typeof IntersectionObserver !== "undefined") {
    const observer = new IntersectionObserver((entries) => {
      isVisible = entries.some((entry) => entry.isIntersecting);
      if (isVisible) start();
      else stop();
    }, { threshold: 0 });
    observer.observe(host);
  }

  if (typeof motionPreference.addEventListener === "function") {
    motionPreference.addEventListener("change", updateMotionPreference);
  } else if (typeof motionPreference.addListener === "function") {
    motionPreference.addListener(updateMotionPreference);
  }

  resize();
})();
