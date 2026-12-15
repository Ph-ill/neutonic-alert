/* global document, IntersectionObserver */
const eye = document.querySelector('.animated.eye');
let visible = false;
function updateMotion() {
  eye.classList.toggle('paused', document.hidden || !visible);
}
const observer = new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  updateMotion();
});
observer.observe(eye);
document.addEventListener('visibilitychange', updateMotion);
