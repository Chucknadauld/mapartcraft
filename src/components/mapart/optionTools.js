import React from "react";

/* The two small buttons next to a setting:
     Auto — the value that should suit this picture and palette best;
     ↺    — Reset: the value the setting starts with.

   `auto` comes from the controller (getAutoPanel): the recommended and the
   default value of every setting, and what to call when a button is
   pressed. A setting without a recommended value gets no buttons.

   The Auto button is lit when the setting already has that value. Its
   tooltip says what it does, the value it would set and whether it is set.

   showValue: put the value itself into the tooltip. That only makes sense
   for a number or a switch — the value of a list is an internal id. */
const describe = (value, getLocaleString) => {
  if (value === true) return getLocaleString("AUTO/ON");
  if (value === false) return getLocaleString("AUTO/OFF");
  return String(value);
};

const OptionTools = ({ optionKey, auto, value, getLocaleString, showValue }) => {
  if (!auto || !auto.recommended || auto.recommended[optionKey] === undefined) return null;
  const recommended = auto.recommended[optionKey];
  const initial = auto.defaults ? auto.defaults[optionKey] : undefined;
  const isSet = value === recommended;
  const autoHint = getLocaleString("AUTO/ONE-HINT") || "Set the value that suits this picture and palette best";
  const autoTitle = [
    showValue ? `${autoHint}: ${describe(recommended, getLocaleString)}` : autoHint,
    isSet ? getLocaleString("AUTO/ONE-SET") || "Already set" : null,
  ]
    .filter(Boolean)
    .join(". ");
  const resetTitle =
    showValue && initial !== undefined
      ? `${getLocaleString("AUTO/RESET-TT")}: ${describe(initial, getLocaleString)}`
      : getLocaleString("AUTO/RESET-TT");
  return (
    <span className="optionTools">
      <button
        type="button"
        className={`optionTool optionTool_auto${isSet ? " optionTool_set" : ""}`}
        onClick={() => auto.onAuto(optionKey)}
        title={autoTitle}
        aria-label={autoTitle}
        aria-pressed={isSet}
      >
        {getLocaleString("AUTO/ONE-TT") || "Auto"}
      </button>
      <button
        type="button"
        className="optionTool optionTool_reset"
        onClick={() => auto.onReset(optionKey)}
        disabled={initial === undefined || value === initial}
        title={resetTitle}
        aria-label={resetTitle}
      >
        ↺
      </button>
    </span>
  );
};

export default OptionTools;
