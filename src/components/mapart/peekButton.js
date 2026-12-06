import React from "react";

import { changedPeekKeys } from "./peek";

import "./peekButton.css";

export const EyeIcon = () => (
  <svg className="peekIcon" viewBox="0 0 16 10" width="16" height="10" aria-hidden="true" focusable="false">
    <path d="M1 5C2.8 2 5.2 0.75 8 0.75S13.2 2 15 5c-1.8 3-4.2 4.25-7 4.25S2.8 8 1 5Z" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="8" cy="5" r="2.1" fill="currentColor" />
  </svg>
);

/* The eye next to a setting or a group of settings. While it is held the
   map shows how it would look with those settings at their defaults.

   `peek` comes from the controller (getPeek): the current values, the
   defaults and what to call on press and release. The eye is only shown
   when at least `minChanged` of `keys` differ from their default: with
   nothing changed there is nothing to compare. A group uses 2, so that its
   eye does not repeat the eye of its only changed setting.

   Mouse and pen: press and hold. Touch: press and hold (the long-press
   menu of the browser is switched off). Keyboard: hold Space or Enter. */
const PeekButton = ({ peek, keys, label, group, minChanged = 1, getLocaleString }) => {
  if (!peek || !keys) return null;
  const changed = changedPeekKeys(keys, peek.values, peek.defaults);
  if (changed.length < minChanged) return null;

  const text = (key, fallback) => (getLocaleString && getLocaleString(key)) || fallback;
  const title = (
    group
      ? text("PEEK/GROUP-TT", "Hold to see the map with every setting of “{name}” at its default")
      : text("PEEK/TT", "Hold to see the map with “{name}” at its default")
  ).replace("{name}", label);

  const start = () => peek.start(changed, label);
  const end = () => peek.end();

  return (
    <button
      type="button"
      className={`peekButton${group ? " peekButton_group" : ""}`}
      title={title}
      aria-label={title}
      onPointerDown={(event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        /* Letting go anywhere ends the peek, not only over the eye. */
        if (event.currentTarget.setPointerCapture) {
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch (error) {
            // Not every pointer can be captured; pointerleave is not needed then.
          }
        }
        start();
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={(event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        if (!event.repeat) start();
      }}
      onKeyUp={(event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        end();
      }}
      onBlur={end}
      onContextMenu={(event) => event.preventDefault()}
    >
      <EyeIcon />
    </button>
  );
};

export default PeekButton;
