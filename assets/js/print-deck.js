"use strict";

function initPrintDeck(deck) {
  const stage = deck.querySelector(".print-stage");
  const cards = Array.from(stage.querySelectorAll(".print-card"));
  if (cards.length < 2) return;

  const controls = deck.querySelector(".print-controls");
  const buttons = Array.from(controls.querySelectorAll("[data-step]"));
  const count = controls.querySelector(".print-count");
  const title = controls.querySelector(".print-title");
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let index = 0;
  let gesture = null;
  let frame = 0;

  function paint() {
    frame = 0;
    const dx = gesture?.dragging && !reducedMotion.matches ? gesture.dx : 0;
    const atEdge = (index === 0 && dx > 0) || (index === cards.length - 1 && dx < 0);
    const progress = dx && !atEdge ? clamp(dx / gesture.width, -1, 1) : 0;
    cards.forEach((card, i) => {
      const offset = i - index;
      const position = clamp(offset + progress, -2, 2);
      const depth = Math.abs(position);
      const x = offset === 0 ? dx * (atEdge ? 0.16 : 0.9) : position * 20;
      const angle = reducedMotion.matches ? 0 : offset === 0 ? clamp(dx / 30, -9, 9) : position * 3;
      const scale = offset === 0 ? 1 : 1 - depth * 0.055;
      card.style.transform = `translate(${x}px, ${depth * -5}px) rotate(${angle}deg) scale(${scale})`;
      card.style.zIndex = String(cards.length - Math.abs(offset));
      card.style.opacity = Math.abs(offset) <= 2 ? "1" : "0";
    });
  }

  function stopGesture() {
    const id = gesture?.id;
    gesture = null;
    stage.classList.remove("is-dragging");
    if (id != null && stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    cancelAnimationFrame(frame);
    paint();
  }

  function show(next) {
    index = clamp(next, 0, cards.length - 1);
    cards.forEach((card, i) => card.setAttribute("aria-hidden", String(i !== index)));
    count.textContent = `${String(index + 1).padStart(2, "0")} / ${String(cards.length).padStart(2, "0")}`;
    title.textContent = cards[index].querySelector("figcaption").textContent;
    buttons[0].disabled = index === 0;
    buttons[1].disabled = index === cards.length - 1;
    stopGesture();
  }

  function selectFragment() {
    const match = cards.findIndex(card => "#" + (card.dataset.printFragment || card.id) === location.hash);
    if (match >= 0) show(match);
  }

  stage.addEventListener("pointerdown", event => {
    if (gesture || !event.isPrimary || event.button !== 0) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY,
      width: stage.clientWidth, dx: 0, dragging: false };
  });
  stage.addEventListener("pointermove", event => {
    if (event.pointerId !== gesture?.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.15) return stopGesture();
      gesture.dragging = true;
      stage.setPointerCapture(event.pointerId);
      stage.classList.add("is-dragging");
    }
    gesture.dx = dx;
    if (!frame) frame = requestAnimationFrame(paint);
  });
  stage.addEventListener("pointerleave", () => {
    if (gesture && !gesture.dragging) stopGesture();
  });
  window.addEventListener("pointerup", event => {
    if (event.pointerId !== gesture?.id) return;
    const distance = event.clientX - gesture.x;
    const threshold = clamp(gesture.width * 0.16, 44, 72);
    if (gesture.dragging && Math.abs(distance) >= threshold) show(index - Math.sign(distance));
    else stopGesture();
  });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    stage.addEventListener(type, event => {
      if (event.pointerId === gesture?.id) stopGesture();
    });
  }
  window.addEventListener("blur", stopGesture);
  buttons.forEach(button => button.addEventListener("click", () => {
    show(index + Number(button.dataset.step));
    if (button.disabled) buttons.find(other => !other.disabled)?.focus({ preventScroll: true });
  }));
  deck.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    show(index + (event.key === "ArrowRight" ? 1 : -1));
    if (buttons.includes(event.target) && event.target.disabled) stage.focus({ preventScroll: true });
  });
  stage.tabIndex = 0;
  stage.setAttribute("role", "group");
  stage.setAttribute("aria-labelledby", cards[index].id + "-hint");
  controls.querySelector(".print-hint").id = cards[index].id + "-hint";
  deck.classList.add("is-stack");
  controls.hidden = false;
  show(0);
  selectFragment();
  window.addEventListener("hashchange", selectFragment);
  reducedMotion.addEventListener("change", stopGesture);
}

document.querySelectorAll("[data-print-deck]").forEach(initPrintDeck);
