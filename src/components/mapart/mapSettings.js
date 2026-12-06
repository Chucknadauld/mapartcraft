import React, { Component } from "react";

import OptionField from "./optionField";
import PeekButton, { EyeIcon } from "./peekButton";

import { OPTION_GROUP_TITLES, OPTION_TABS, optionsForGroup } from "./optionSchema";

import { CLEANUP_PRESETS } from "../../presets/cleanupPresets";
import { presetName } from "../../presets/presetFormat";

import "./mapSettings.css";

class MapSettings extends Component {
  state = { activeTab: OPTION_TABS[0].id };

  /* Итоговое распространение ошибки по каналам = сила × баланс / 100.
     Так же считает воркер: (propagation / 100) * ditherStrength. */
  static effectivePropagation(values) {
    const strength = values.optionValue_dithering_strength || 0;
    return [
      values.optionValue_dithering_propagation_red,
      values.optionValue_dithering_propagation_green,
      values.optionValue_dithering_propagation_blue,
    ].map((propagation) => Math.round((strength * (propagation || 0)) / 100));
  }

  /* В группе могут быть несколько записей с одним кастомным полем
     (например, размер карты X и Y). Такое поле рисуется один раз. */
  static filterVisibleOptions(options, values) {
    const seenCustomFields = new Set();
    return options.filter((option) => {
      if (option.showIf && !option.showIf(values)) return false;
      if (option.custom) {
        if (seenCustomFields.has(option.custom)) return false;
        seenCustomFields.add(option.custom);
      }
      return true;
    });
  }

  /* The settings an eye covers. A custom field is drawn once for all the
     entries that share it (filterVisibleOptions), so its eye covers them all. */
  static peekKeysFor(option, groupOptions) {
    if (!option.custom) return [option.key];
    return groupOptions.filter((entry) => entry.custom === option.custom).map((entry) => entry.key);
  }

  renderGroup(group, optionValues, optionHandlers, getLocaleString, context) {
    const groupOptions = optionsForGroup(group);
    const options = MapSettings.filterVisibleOptions(groupOptions, optionValues);
    if (options.length === 0) return null;
    const title = getLocaleString(OPTION_GROUP_TITLES[group]);
    /* The eye of the group: every visible setting of it at once. Shown when
       two or more of them are changed; with one, its own eye does the same. */
    const groupKeys = options.flatMap((option) => MapSettings.peekKeysFor(option, groupOptions));
    return (
      <fieldset className="settingsGroup" key={group}>
        <legend>
          {title}
          <PeekButton
            peek={context ? context.peek : null}
            keys={groupKeys}
            label={title}
            group
            minChanged={2}
            getLocaleString={getLocaleString}
          />
        </legend>
        {options.map((option) => (
          <OptionField
            key={option.key}
            option={option}
            values={optionValues}
            handlers={optionHandlers}
            getLocaleString={getLocaleString}
            context={context}
            peekKeys={option.custom ? MapSettings.peekKeysFor(option, groupOptions) : null}
          />
        ))}
        {group === "ditherBalance" ? (
          <small className="settingsBalanceHint">
            {getLocaleString("MAP-SETTINGS/DITHERING/BALANCE-HINT")}
            <br />
            <b>
              {getLocaleString("MAP-SETTINGS/DITHERING/EFFECTIVE")}:{" "}
              {MapSettings.effectivePropagation(optionValues).map((value, index) => (
                <React.Fragment key={index}>
                  {index > 0 ? " · " : ""}
                  {"RGB"[index]} {value}%
                </React.Fragment>
              ))}
            </b>
          </small>
        ) : null}
        {group === "cleanup" ? (
          <React.Fragment>
            <div className="settingsCleanupPresets">
              {CLEANUP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => context.onApplyCleanupPreset(preset.id)}
                >
                  {presetName(preset, getLocaleString)}
                </button>
              ))}
            </div>
            <small className="settingsCleanupHint">{getLocaleString("STUDIO/CLEANUP-HINT")}</small>
          </React.Fragment>
        ) : null}
      </fieldset>
    );
  }

  render() {
    const { getLocaleString, optionValues, optionHandlers, context } = this.props;
    const { activeTab } = this.state;
    const activeTabDefinition = OPTION_TABS.find((tab) => tab.id === activeTab) || OPTION_TABS[0];

    return (
      <div className="section settingsDiv">
        <h2>{getLocaleString("MAP-SETTINGS/TITLE")}</h2>
        <div className="settingsTabs" role="tablist">
          {OPTION_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`settingsTab-${tab.id}`}
              aria-selected={tab.id === activeTab}
              aria-controls="settingsTabPanel"
              className={`settingsTab${tab.id === activeTab ? " active" : ""}`}
              onClick={() => this.setState({ activeTab: tab.id })}
            >
              {getLocaleString(tab.labelKey)}
            </button>
          ))}
        </div>
        {context && context.auto ? (
          <div className="settingsAutoBar">
            <div className="settingsAutoButtons">
              <button type="button" className="settingsAutoButton" onClick={context.auto.onAutoAll} title={getLocaleString("AUTO/ALL-TT")}>
                {getLocaleString("AUTO/ALL")}
              </button>
              <button
                type="button"
                className={`settingsAutoButton${context.auto.person ? " active" : ""}`}
                aria-pressed={!!context.auto.person}
                onClick={context.auto.onTogglePerson}
                title={getLocaleString("AUTO/PERSON-TT")}
              >
                {getLocaleString("AUTO/PERSON")}
              </button>
              <button type="button" className="settingsAutoButton" onClick={context.auto.onResetAll} title={getLocaleString("AUTO/RESET-ALL-TT")}>
                {getLocaleString("AUTO/RESET-ALL")}
              </button>
              <button
                type="button"
                className="settingsAutoButton"
                onClick={context.auto.onRestoreDefaults}
                title={getLocaleString("AUTO/DEFAULTS-TT")}
              >
                {getLocaleString("AUTO/DEFAULTS")}
              </button>
            </div>
            <small className="settingsAutoSummary">
              {getLocaleString("AUTO/SUMMARY")
                .replace("{kind}", getLocaleString(`AUTO/KIND-${String(context.auto.kind || "photo").toUpperCase()}`))
                .replace("{tones}", String(context.auto.tones))}
            </small>
            {/* What the small buttons next to the settings do. */}
            <small className="settingsAutoLegend">
              <span className="settingsAutoLegendItem">
                <span className="optionTool optionTool_auto optionTool_legend" aria-hidden="true">
                  {getLocaleString("AUTO/ONE-TT") || "Auto"}
                </span>
                {getLocaleString("AUTO/LEGEND-AUTO") || "the value that suits this picture best"}
              </span>
              <span className="settingsAutoLegendItem">
                <span className="optionTool optionTool_legend" aria-hidden="true">
                  ↺
                </span>
                {getLocaleString("AUTO/LEGEND-RESET") || "back to the default"}
              </span>
              <span className="settingsAutoLegendItem">
                <span className="peekButton optionTool_legend" aria-hidden="true">
                  <EyeIcon />
                </span>
                {getLocaleString("AUTO/LEGEND-PEEK") || "hold to see the map without the change"}
              </span>
            </small>
          </div>
        ) : null}
        <div className="settingsTabPanel" id="settingsTabPanel" role="tabpanel" aria-labelledby={`settingsTab-${activeTab}`}>
          {activeTabDefinition.groups.map((group) =>
            this.renderGroup(group, optionValues, optionHandlers, getLocaleString, context)
          )}
        </div>
      </div>
    );
  }
}

export default MapSettings;
