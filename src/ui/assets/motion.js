/* global document, window, IntersectionObserver, requestAnimationFrame, cancelAnimationFrame */
const eye = document.querySelector('.animated.eye');
const pupil = document.querySelector('.contact-heading .pupil');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
let visible = false;
let pointer;
let glance;
let frame;

function schedule() {
  if (pointer && !frame && visible && !document.hidden && !reduced.matches && pupil) {
    frame = requestAnimationFrame(follow);
  }
}

function follow() {
  frame = undefined;
  const rect = eye.getBoundingClientRect();
  const dx = pointer.clientX - rect.left - rect.width * 0.5;
  const dy = pointer.clientY - rect.top - rect.height * 0.51;
  // In SVG units the iris has 23 units of clearance from centre, the pupil needs 15.
  const scale = 8 / Math.max(1, rect.width, Math.hypot(dx, dy));
  const transform = `translate(${dx * scale}%, ${dy * scale}%)`;
  if (pointer.touch) {
    // Run the look and return together with the burst and squish, without a second timer.
    const start = window.getComputedStyle(pupil).transform;
    glance?.cancel();
    pupil.style.transform = '';
    glance = pupil.animate([
      { transform: start, easing: 'ease-out' },
      { transform, offset: 0.3 },
      { transform, offset: 0.7, easing: 'ease-out' },
      { transform: 'none' },
    ], 650);
    pointer = undefined;
  } else {
    glance?.cancel();
    glance = undefined;
    pupil.style.transform = transform;
  }
}

function track(event) {
  if (reduced.matches || !event.isPrimary) return;
  const touch = event.pointerType === 'touch';
  if (touch && (!visible || document.hidden)) return;
  pointer = { clientX: event.clientX, clientY: event.clientY, touch };
  // Read eye geometry before press() changes styles and inserts the burst.
  if (event.type === 'pointerdown' && visible && !document.hidden) {
    cancelAnimationFrame(frame);
    follow();
  } else {
    schedule();
  }
}

function updateMotion() {
  visible = onscreen.has(eye);
  const inactive = document.hidden || reduced.matches;
  for (const group of document.querySelectorAll('.animated.eye, .landing h1, .landing .cans')) {
    group.classList.toggle('paused', inactive || !onscreen.has(group));
  }
  document.querySelector('.ambient')?.classList.toggle('paused', inactive);
  if (inactive || !visible) {
    cancelAnimationFrame(frame);
    frame = undefined;
    glance?.cancel();
    if (pointer?.touch) pointer = undefined;
    if (reduced.matches && pupil) {
      pointer = undefined;
      pupil.style.transform = '';
    }
  } else {
    schedule();
  }
}
const onscreen = new Set();
const observer = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) onscreen.add(target);
    else onscreen.delete(target);
  }
  updateMotion();
});
observer.observe(eye);
document.addEventListener('visibilitychange', updateMotion);
reduced.addEventListener('change', updateMotion);
if (pupil) {
  document.addEventListener('pointermove', track);
  document.addEventListener('pointerdown', track);
  window.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  setupLanding();
}

function setupLanding() {
  const small = window.matchMedia('(max-width: 640px)');
  const ambient = layer('ambient');
  const burst = layer('burst');
  const emojis = [...'🍬🍭🍓🍋🍇🍑🍒🫐🍉🥭🥤⚡🌸🗾🗻🍡🍥🎌👀🔔📬📦🛒✨🎉💖'];
  for (const group of document.querySelectorAll('h1, .cans')) {
    observer.observe(group);
    group.querySelectorAll('b, .can').forEach((item, i) => {
      const delay = item.matches('b') ? -6 + i * 0.09 : i * -0.58;
      item.style.setProperty('--delay', delay + 's');
    });
  }

  function layer(name) {
    const el = document.createElement('div');
    el.className = 'confetti ' + name;
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  function randomEmoji() {
    return emojis[Math.floor(Math.random() * emojis.length)];
  }

  function charm(left, top) {
    const el = document.createElement('span');
    el.style.left = left;
    el.style.top = top;
    return el;
  }

  // Keep drift on the compositor. In Chromium even listening for animationiteration
  // causes frequent style recalculation. Wake only at the next invisible boundary.
  const floats = [];
  const size = 32;
  let timer;
  function refresh() {
    if (document.hidden || !floats.length) return;
    const now = window.performance.now();
    let next = Infinity;
    for (const lane of floats) {
      if (now >= lane.next) {
        lane.next = now + lane.duration - (now - lane.next) % lane.duration;
        lane.ctx.clearRect(0, 0, size, size);
        lane.ctx.fillText(randomEmoji(), size / 2, size / 2);
      }
      next = Math.min(next, lane.next - now);
    }
    timer = window.setTimeout(refresh, Math.ceil(next));
  }

  // Read CSS timing only at startup and on resume. Reading it on every swap
  // forces a style update even when the animation is already composited.
  function sync() {
    window.clearTimeout(timer);
    for (const pop of burst.getAnimations({ subtree: true })) {
      if (document.hidden) pop.pause();
      else pop.play();
    }
    if (document.hidden) return;
    const now = window.performance.now();
    for (const lane of floats) {
      const { duration, localTime, delay } = lane.animation.effect.getComputedTiming();
      lane.duration = duration;
      lane.next = now + duration - (localTime - delay) % duration;
    }
    refresh();
  }

  function populate() {
    window.clearTimeout(timer);
    floats.length = 0;
    ambient.remove();
    burst.remove();
    ambient.replaceChildren();
    burst.replaceChildren();
    if (reduced.matches) {
      for (const target of document.querySelectorAll('.pressed')) target.classList.remove('pressed');
      return;
    }
    ambient.classList.toggle('paused', document.hidden);
    document.body.append(ambient, burst);
    const scale = window.devicePixelRatio;
    const lanes = [[7, 35], [88, 45], [13, 72], [82, 88], [4, 99], [92, 67],
      [26, 61], [73, 52], [17, 56], [80, 65], [31, 83], [64, 85]];
    lanes.slice(0, small.matches ? 6 : 12).forEach(([left, top], i) => {
      const el = charm(left + '%', top + '%');
      el.style.animationDelay = `${-i * 1.37}s`;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size * scale;
      el.append(canvas);
      ambient.append(el);
    });
    for (const el of ambient.children) {
      // A detached drawing surface avoids style recalculation on fillText.
      const canvas = el.firstChild;
      const surface = canvas.transferControlToOffscreen?.() ?? canvas;
      const ctx = surface.getContext('2d');
      ctx.scale(scale, scale);
      const style = window.getComputedStyle(el);
      ctx.font = style.fontSize + ' ' + style.fontFamily;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(randomEmoji(), size / 2, size / 2);
      const [animation] = el.getAnimations();
      if (animation) floats.push({ animation, ctx });
    }
    sync();
  }

  function press(event) {
    if (document.hidden || reduced.matches || !event.isPrimary || event.button !== 0) return;
    const target = event.target.closest('h1 b, .animated.eye, .can, button, .button');
    target?.classList.add('pressed');
    burst.replaceChildren();
    const count = small.matches ? 5 : 8;
    for (let i = 0; i < count; i++) {
      const el = charm(event.clientX + 'px', event.clientY + 'px');
      el.textContent = randomEmoji();
      const angle = (i / count) * Math.PI * 2;
      const end = `translate(${65 * Math.cos(angle)}px, ${55 * Math.sin(angle) - 25}px)`;
      const pop = el.animate([
        { transform: 'translate(-50%, -50%) scale(0.3)', opacity: 1, easing: 'ease-out' },
        { transform: end + ' scale(1.1)', opacity: 1, offset: 0.55, easing: 'ease-out' },
        { transform: end + ' translateY(-22px) scale(0.45)', opacity: 0 },
      ], { duration: 650, fill: 'forwards' });
      pop.onfinish = () => el.remove();
      burst.append(el);
    }
  }

  populate();
  small.addEventListener('change', populate);
  reduced.addEventListener('change', populate);
  document.addEventListener('pointerdown', press);
  document.addEventListener('visibilitychange', sync);
  document.addEventListener('animationend', (event) => {
    if (event.animationName !== 'squish') return;
    event.target.classList.remove('pressed');
  });
}
