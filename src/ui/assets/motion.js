/* global document, window, IntersectionObserver, requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout */
const eye = document.querySelector('.animated.eye');
const pupil = document.querySelector('.contact-heading .pupil');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
let visible = false;
let pointer;
let idleTimer;
let frame;
let x = 0;
let y = 0;

function schedule() {
  if (!frame && visible && !document.hidden && !reduced.matches && (pointer || x || y)) {
    frame = requestAnimationFrame(follow);
  }
}

function follow() {
  frame = undefined;
  let targetX = 0;
  let targetY = 0;
  if (pointer) {
    const rect = eye.getBoundingClientRect();
    const dx = pointer.clientX - rect.left - rect.width * 0.5;
    const dy = pointer.clientY - rect.top - rect.height * 0.51;
    // In SVG units the iris has 23 units of clearance from centre, the pupil needs 15.
    const scale = 8 / Math.max(1, rect.width, Math.hypot(dx, dy));
    targetX = dx * scale;
    targetY = dy * scale;
  }
  const settled = Math.hypot(targetX - x, targetY - y) < 0.05;
  x = settled ? targetX : x + (targetX - x) * 0.2;
  y = settled ? targetY : y + (targetY - y) * 0.2;
  pupil.style.transform = x || y ? `translate(${x}px, ${y}px)` : '';
  if (!settled) schedule();
}

function track(event) {
  if (reduced.matches || !event.isPrimary) return;
  pointer = { clientX: event.clientX, clientY: event.clientY };
  clearTimeout(idleTimer);
  if (event.pointerType === 'touch') {
    idleTimer = setTimeout(() => {
      pointer = undefined;
      schedule();
    }, 800);
  }
  schedule();
}

function updateMotion() {
  const paused = document.hidden || !visible || reduced.matches;
  eye.classList.toggle('paused', paused);
  if (paused) {
    cancelAnimationFrame(frame);
    frame = undefined;
    if (reduced.matches && pupil) {
      pointer = undefined;
      x = y = 0;
      pupil.style.transform = '';
    }
  } else {
    schedule();
  }
}
const observer = new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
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
}
