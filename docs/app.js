'use strict';

const demo = document.getElementById('demo');
const pill = document.getElementById('pill');
const card = document.getElementById('card');
const inner = card.querySelector('.card-inner');

/* the closed card is laid out at the pill's exact size, so it grows out of it */
const measure = () => {
  const w = pill.getBoundingClientRect().width;
  if (w) card.style.setProperty('--pill-w', `${Math.ceil(w)}px`);
  const h = inner.getBoundingClientRect().height;
  if (h) card.style.setProperty('--open-h', `${Math.ceil(h)}px`);
};

const setOpen = (open) => {
  if (open) measure();
  demo.classList.toggle('open', open);
};

demo.addEventListener('pointerenter', (e) => {
  if (e.pointerType !== 'touch') setOpen(true);
});
demo.addEventListener('pointerleave', (e) => {
  if (e.pointerType !== 'touch') setOpen(false);
});
pill.addEventListener('click', () => setOpen(!demo.classList.contains('open')));
window.addEventListener('resize', measure);

measure();
if (window.ResizeObserver) new ResizeObserver(measure).observe(inner);
