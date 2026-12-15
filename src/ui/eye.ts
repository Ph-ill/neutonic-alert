const irisBase = `<rect x="27" y="28" width="46" height="46" rx="17" fill="currentColor"/>`;
const pupil = `<circle cx="50" cy="51" r="15" fill="#202125"/>
  <circle cx="44" cy="45" r="4.6" fill="white"/>`;

// One set of paint servers per page. The cans inherit their iris colour from CSS.
export const eyeDefs = `<svg aria-hidden="true" width="0" height="0" class="eye-defs">
<defs>
  <linearGradient id="toffee" x2=".35" y2="1">
    <stop stop-color="#fff28d"/><stop offset=".5" stop-color="#ffbd20"/><stop offset="1" stop-color="#f06719"/>
  </linearGradient>
  <linearGradient id="berry" x2=".8" y2=".6">
    <stop stop-color="#ff9766"/><stop offset=".5" stop-color="#ff5980"/><stop offset="1" stop-color="#823689"/>
  </linearGradient>
  <linearGradient id="ice" x2=".4" y2="1">
    <stop stop-color="#7bffff"/><stop offset=".45" stop-color="#11c4db"/><stop offset="1" stop-color="#4744a2"/>
  </linearGradient>
  <radialGradient id="glaze" cx=".42" cy=".35" r=".66">
    <stop offset=".62" stop-color="#fff" stop-opacity="0"/>
    <stop offset=".91" stop-color="#662038" stop-opacity=".36"/>
    <stop offset="1" stop-color="#ffcf92"/>
  </radialGradient>
  <linearGradient id="pearl" x2="0" y2="1">
    <stop stop-color="#ba94a8"/><stop offset=".34" stop-color="#fffdf5"/><stop offset="1" stop-color="#f9dfd4"/>
  </linearGradient>
  <circle id="ball" cx="50" cy="50" r="49"/>
  <clipPath id="rim"><use href="#ball"/></clipPath>
  <g id="marble" clip-path="url(#rim)">
    <use href="#ball" fill="url(#toffee)"/>
    <path fill="url(#berry)" d="M-4 66Q-7 9 40 14C74 19 80 5 76 -6Q110 20 97 61C86 7 25 54 3 42Z"/>
    <path fill="url(#ice)" d="M0 59C13 -6 64 48 91 5C78 45 42 21 20 53Z"/>
    <path fill="url(#berry)" d="M-3 43C21 85 79 32 104 62Q100 97 48 103C91 80 9 108 -3 43"/>
    <path fill="url(#ice)" d="M5 48C26 93 77 45 98 80C69 64 45 105 5 48"/>
    <path fill="url(#toffee)" d="M17 71C54 102 92 46 103 65C80 59 52 118 17 71"/>
    <use href="#ball" fill="url(#glaze)"/>
    <path d="M16 29Q23 16 38 12" fill="none" stroke="#fff" stroke-opacity=".75" stroke-linecap="round" stroke-width="7"/>
    <circle cx="49" cy="10" r="3" fill="white"/>
  </g>
  <path id="almond" d="M8 51Q50 3 92 51Q50 99 8 51Z"/>
  <clipPath id="lids"><use href="#almond"/></clipPath>
  <g id="iris">
    ${irisBase}${pupil}
  </g>
  <clipPath id="scaled-lids" clipPathUnits="objectBoundingBox"><use href="#almond" transform="scale(.01)"/></clipPath>
</defs></svg>`;

export const eye = `<svg class="eye" viewBox="0 0 100 100" aria-hidden="true">
  <use href="#marble"/>
  <g class="blink">
    <use href="#almond" fill="url(#pearl)" stroke="#57263d" stroke-width="2"/>
    <g clip-path="url(#lids)"><use class="gaze" href="#iris"/></g>
  </g>
  <path class="squint" d="M23 57Q50 24 77 57" stroke="#352235" stroke-width="9" stroke-linecap="round" fill="none"/>
</svg>`;

// Let the compositor move the eyelids and iris independently of the painted marble.
export const animatedEye = `<i class="eye animated" aria-hidden="true">
  <svg viewBox="0 0 100 100"><use href="#marble"/></svg>
  <i class="blink">
    <svg viewBox="0 0 100 100"><use href="#almond" fill="url(#pearl)" stroke="#57263d" stroke-width="2"/></svg>
    <i class="lids"><i class="gaze">
      <svg viewBox="0 0 100 100">${irisBase}</svg>
      <svg class="pupil" viewBox="0 0 100 100">${pupil}</svg>
    </i></i>
  </i>
</i>`;
