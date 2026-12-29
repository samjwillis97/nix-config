import { Schema } from "effect";
import { Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { filterCommands, type CommandGroup, type WaybookCommand } from "./commands.ts";
import { LENS_COMMAND_PREFIX, LENS_PRESETS, type LensPresetId } from "./lenses.ts";
import "./command-palette.css";

const INPUT_REF_NAME = "CommandPalette.input";
const OPTION_REF_NAME = "CommandPalette.option";
const LIST_REF_NAME = "CommandPalette.list";
const LIST_ID = "wb-palette-results";
const OPTION_ID_PREFIX = "wb-palette-option-";
const GROUP_ID_PREFIX = "wb-palette-group-";
const PLACEHOLDER = "Type a command or jump to…";
const EMPTY_MESSAGE = "No matching commands";
const DIALOG_LABEL = "Command palette";
const INPUT_LABEL = "Search commands";
const LIST_LABEL = "Commands";
const KEY_ESCAPE = "Escape";
const KEY_TAB = "Tab";
const KEY_ARROW_DOWN = "ArrowDown";
const KEY_ARROW_UP = "ArrowUp";
const KEY_ENTER = "Enter";
const TAB_TARGET_INPUT = "input";
const TAB_TARGET_LIST = "list";
const TAB_TARGET_SCHEMA = Schema.Literals([TAB_TARGET_INPUT, TAB_TARGET_LIST]);
type TabTarget = typeof TAB_TARGET_SCHEMA.Type;
const NAVIGATION_KEYS = new Set([KEY_ARROW_DOWN, KEY_ARROW_UP, KEY_ENTER]);
type PaletteGroupName = CommandGroup | "Lenses";

interface PaletteItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly group: PaletteGroupName;
  readonly shortcut?: string;
  readonly lensId?: LensPresetId;
  readonly commandId?: WaybookCommand["id"];
}

// Canonical group order keeps the palette predictable when results rank across groups.
const COMMAND_GROUP_ORDER: readonly PaletteGroupName[] = [
  "Lenses",
  "Add",
  "Navigate",
  "Explore",
  "Trip",
  "View",
];
const EMPTY_QUERY = "";
const INITIAL_INDEX = 0;
const EMPTY_INDEX = -1;
const ACTIVE_STEP_DOWN = 1;
const ACTIVE_STEP_UP = -1;
const CLOSE_LABEL = "Close command palette";

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const raw = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(raw);
}

// Match modifier glyphs to the user's OS (⌘/⌥/⇧ on Apple, Ctrl/Alt/Shift elsewhere).
function formatShortcut(shortcut: string): string {
  if (!isApplePlatform()) {
    return shortcut;
  }
  return shortcut
    .replace(/\bCtrl\+/gi, "⌘")
    .replace(/\bAlt\+/gi, "⌥")
    .replace(/\bShift\+/gi, "⇧");
}

type PaletteBuilder = View.WithTags<
  CommandPaletteMessage,
  typeof CommandPaletteProps.Type,
  Html.Elements
>;

function renderLensIcon(h: PaletteBuilder, presetId: LensPresetId) {
  const icon = (...children: ReadonlyArray<unknown>) =>
    h.svg
      .attrs({
        width: "15",
        height: "15",
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      })
      .class("wb-palette__icon-svg")
      .children(...(children as Parameters<ReturnType<typeof h.svg.class>["children"]>));

  switch (presetId) {
    case "unbooked":
      return icon(
        h.path.attrs({
          d: "M2.5 5.2a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v1.4a1.4 1.4 0 0 0 0 2.8v1.4a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.4a1.4 1.4 0 0 0 0-2.8z",
        }),
        h.path.attrs({ d: "M6.5 4.4v7.2", "stroke-dasharray": "1.8 1.8" }),
      );
    case "gaps":
      return icon(
        h.path.attrs({ d: "M8 2.4 14 13H2z" }),
        h.path.attrs({ d: "M8 6.4v3.1M8 11.4h.01" }),
      );
    case "under-budget":
      return icon(
        h.path.attrs({
          d: "M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3a1 1 0 0 1 0 1.4l-4.3 4.3a1 1 0 0 1-1.4 0z",
        }),
        h.circle.attrs({ cx: "5.7", cy: "5.7", r: "0.9", fill: "currentColor", stroke: "none" }),
      );
    case "nearby-ideas":
      return icon(
        h.circle.attrs({ cx: "8", cy: "8", r: "5.5" }),
        h.path.attrs({ d: "M10.4 5.6 9.1 9.1 5.6 10.4 6.9 6.9z" }),
      );
    case "split":
      return icon(
        h.rect.attrs({ x: "2.3", y: "3", width: "11.4", height: "10", rx: "2" }),
        h.path.attrs({ d: "M8 3v10" }),
        h.path.attrs({ d: "M4.5 8h1.8M9.7 8h1.8" }),
      );
    case "search":
      return icon(
        h.circle.attrs({ cx: "7", cy: "7", r: "4.4" }),
        h.path.attrs({ d: "M10.4 10.4 13.5 13.5" }),
      );
  }
}

function renderCommandIcon(h: PaletteBuilder, id: WaybookCommand["id"]) {
  const icon = (...children: ReadonlyArray<unknown>) =>
    h.svg
      .attrs({
        width: "15",
        height: "15",
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      })
      .class("wb-palette__icon-svg")
      .children(...(children as Parameters<ReturnType<typeof h.svg.class>["children"]>));

  switch (id) {
    case "add-day":
      return icon(
        h.rect.attrs({ x: "2", y: "3", width: "12", height: "11", rx: "2" }),
        h.path.attrs({ d: "M5 1.8v2.4M11 1.8v2.4M2 6.5h12M8 8.8v3M6.5 10.3h3" }),
      );
    case "add-bucket":
      return icon(
        h.path.attrs({
          d: "M8 2a4 4 0 0 0-2.2 7.34c.46.31.7.82.7 1.38V11h3v-.28c0-.56.24-1.07.7-1.38A4 4 0 0 0 8 2z",
        }),
        h.path.attrs({ d: "M6.5 13h3M7 14.5h2" }),
      );
    case "add-compare":
      return icon(
        h.path.attrs({ d: "M2.5 4.5h2.2c1.2 0 1.9.7 2.8 2l1.4 2c.9 1.3 1.6 2 2.8 2h1.8" }),
        h.path.attrs({ d: "M11.6 8.6l1.9 1.9-1.9 1.9" }),
        h.path.attrs({ d: "M2.5 11.5h2.2c.8 0 1.4-.3 2-.9" }),
        h.path.attrs({ d: "M9.3 5.4c.6-.6 1.2-.9 2.2-.9h2" }),
        h.path.attrs({ d: "M11.6 2.6l1.9 1.9-1.9 1.9" }),
      );
    case "add-flight":
    case "toggle-flights":
      return icon(
        h.path.attrs({
          d: "M14 2.5L9.2 13.8l-1.9-4.5-4.5-1.9z",
        }),
        h.path.attrs({ d: "M14 2.5L7.3 9.3" }),
      );
    case "add-stay":
      return icon(
        h.path.attrs({
          d: "M2 12.5V5.5M2 9.5h12v3M5 9.5V7.8a1.2 1.2 0 0 1 1.2-1.2h2.4a1.2 1.2 0 0 1 1.2 1.2v1.7M14 9.5V8a1.5 1.5 0 0 0-1.5-1.5H9.8",
        }),
      );
    case "add-note":
      return icon(
        h.path.attrs({
          d: "M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z",
        }),
        h.path.attrs({ d: "M5.5 6h5M5.5 8.5h5M5.5 11h3" }),
      );
    case "paste-import":
      return icon(
        h.rect.attrs({ x: "3", y: "3.5", width: "10", height: "11", rx: "1.6" }),
        h.path.attrs({ d: "M6 2.5h4v2H6zM5.5 7.5h5M5.5 10.2h5M5.5 12.6h3" }),
      );
    case "focus-show-all":
      return icon(
        h.path.attrs({ d: "M2 4l4-1.5L10 4l4-1.5v9.5L10 13.5 6 12l-4 1.5z" }),
        h.path.attrs({ d: "M6 2.5V12M10 4v9.5" }),
      );
    case "mode-plan":
      return icon(h.path.attrs({ d: "M4 4h8M4 8h8M4 12h5" }));
    case "mode-travel":
      return icon(
        h.circle.attrs({ cx: "8", cy: "8", r: "5.5" }),
        h.path.attrs({ d: "M10.5 5.5l-1.8 3.2-3.2 1.8 1.8-3.2z" }),
      );
    case "open-history":
      return icon(
        h.path.attrs({ d: "M2.8 8a5.2 5.2 0 1 0 1.4-3.5L2.8 6" }),
        h.path.attrs({ d: "M2.8 2.8V6H6" }),
        h.path.attrs({ d: "M8 5.2V8l2 1.3" }),
      );
    case "open-maybe":
    case "toggle-map-mode":
      return icon(
        h.path.attrs({ d: "M8 14s4.5-4 4.5-7.4a4.5 4.5 0 0 0-9 0C3.5 10 8 14 8 14z" }),
        h.circle.attrs({ cx: "8", cy: "6.5", r: "1.4" }),
      );
    case "try-berlin":
    case "try-amsterdam":
      return icon(
        h.circle.attrs({ cx: "8", cy: "8", r: "5.5" }),
        h.path.attrs({ d: "M2.5 8h11M8 2.5a8.5 8.5 0 0 1 0 11M8 2.5a8.5 8.5 0 0 0 0 11" }),
      );
    case "save-checkpoint":
      return icon(h.path.attrs({ d: "M4 2.5h8v11L8 11l-4 2.5z" }));
    case "open-settings":
      return icon(
        h.circle.attrs({ cx: "8", cy: "8", r: "2.1" }),
        h.path.attrs({
          d: "M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1",
        }),
      );
    case "open-agent":
      return icon(
        h.path.attrs({
          d: "M8 2l1.2 3.6L12.8 7 9.2 8.2 8 11.8 6.8 8.2 3.2 7l3.6-1.4z",
        }),
      );
    case "export-json":
      return icon(
        h.path.attrs({ d: "M8 10V2.8M5.2 5.6L8 2.8l2.8 2.8" }),
        h.path.attrs({ d: "M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2" }),
      );
    case "toggle-theme":
      return icon(
        h.circle.attrs({ cx: "8", cy: "8", r: "5.2" }),
        h.path.attrs({ d: "M8 2.8v10.4" }),
      );
  }
}

const InputRef = Html.ref(INPUT_REF_NAME, "input");
const OptionRef = Html.ref(OPTION_REF_NAME, "button");
const ListRef = Html.ref(LIST_REF_NAME, "div");
const silent = () => Component.noop;

const CommandPaletteProps = Schema.Struct({
  hasTrip: Schema.Boolean,
  hasFlights: Schema.Boolean,
});

const CommandPaletteModelSchema = Schema.Struct({
  query: Schema.String,
  active: Schema.Number,
});
type CommandPaletteModel = typeof CommandPaletteModelSchema.Type;

const CommandPaletteMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { query: Schema.String },
  PressedArrowDown: {},
  PressedArrowUp: {},
  PressedEnter: {},
  MovedFocus: { target: TAB_TARGET_SCHEMA },
  ClickedCommand: { id: Schema.String },
  Dismissed: {},
});
type CommandPaletteMessage = typeof CommandPaletteMessage.Type;

interface PaletteKeyPayload {
  readonly key: string;
  readonly composing: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
}

const CommandPaletteEvents = UiSchema.TaggedEnum({
  Run: { id: Schema.String },
  Close: {},
});

interface CommandPaletteGroup {
  readonly group: PaletteGroupName;
  readonly commands: readonly PaletteItem[];
}

function optionId(index: number): string {
  return `${OPTION_ID_PREFIX}${index}`;
}

function groupHeadingId(group: PaletteGroupName): string {
  return `${GROUP_ID_PREFIX}${group.toLowerCase()}`;
}

function initialModel(): CommandPaletteModel {
  return { query: EMPTY_QUERY, active: INITIAL_INDEX };
}

function filterLensItems(query: string, hasTrip: boolean): PaletteItem[] {
  if (!hasTrip) {
    return [];
  }
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter((token) => token.length > 0);
  return LENS_PRESETS.filter((preset) => {
    if (tokens.length === 0) {
      return true;
    }
    const haystack = [preset.title, preset.subtitle, preset.tag, ...preset.keywords]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  }).map((preset) => ({
    id: `${LENS_COMMAND_PREFIX}${preset.id}`,
    title: preset.title,
    subtitle: preset.subtitle,
    group: "Lenses" as const,
    lensId: preset.id,
  }));
}

function toPaletteItem(command: WaybookCommand): PaletteItem {
  return {
    id: command.id,
    title: command.title,
    subtitle: command.subtitle,
    group: command.group,
    ...(command.shortcut !== undefined ? { shortcut: command.shortcut } : {}),
    commandId: command.id,
  };
}

function buildCommandGroups(commands: readonly PaletteItem[]): CommandPaletteGroup[] {
  const groups: CommandPaletteGroup[] = [];
  for (const group of COMMAND_GROUP_ORDER) {
    const groupCommands = commands.filter((command) => command.group === group);
    if (groupCommands.length === 0) {
      continue;
    }
    groups.push({ group, commands: groupCommands });
  }
  return groups;
}

function visibleGroups(
  query: string,
  hasTrip: boolean,
  hasFlights: boolean,
): CommandPaletteGroup[] {
  const matches = filterCommands(query, { hasTrip, hasFlights }).map(toPaletteItem);
  const lensMatches = filterLensItems(query, hasTrip);
  return buildCommandGroups([...lensMatches, ...matches]);
}

function visibleCommands(query: string, hasTrip: boolean, hasFlights: boolean): PaletteItem[] {
  return visibleGroups(query, hasTrip, hasFlights).flatMap((bucket) => bucket.commands);
}

function clampActive(active: number, count: number): number {
  if (count <= 0) {
    return EMPTY_INDEX;
  }
  if (active < 0) {
    return INITIAL_INDEX;
  }
  if (active >= count) {
    return count - 1;
  }
  return active;
}

// Arrow navigation wraps at both ends of the grouped command list.
function wrappedNextActive(active: number, count: number, step: number): number {
  if (count <= 0) {
    return EMPTY_INDEX;
  }
  const current = clampActive(active, count);
  return (current + step + count) % count;
}

// Keep the active option visible inside the results scroll area.
function scrollToOption(index: number) {
  return HtmlCommand.scrollIntoView(OptionRef.at(optionId(index)), silent, {
    block: "nearest",
    inline: "nearest",
  });
}

function otherTabTarget(source: TabTarget): TabTarget {
  return source === TAB_TARGET_INPUT ? TAB_TARGET_LIST : TAB_TARGET_INPUT;
}

// Shared keyboard behavior for the input and results list: Escape dismisses and Tab wraps between the two focus stops.
function paletteKeyMessage(
  source: TabTarget,
  payload: PaletteKeyPayload,
): CommandPaletteMessage | undefined {
  if (payload.composing || payload.ctrl || payload.alt || payload.meta) {
    return undefined;
  }
  if (payload.key === KEY_ESCAPE) {
    return CommandPaletteMessage.Dismissed();
  }
  if (payload.key === KEY_TAB) {
    return CommandPaletteMessage.MovedFocus({
      target: otherTabTarget(source),
    });
  }
  if (payload.shift || !NAVIGATION_KEYS.has(payload.key)) {
    return undefined;
  }
  if (payload.key === KEY_ARROW_DOWN) {
    return CommandPaletteMessage.PressedArrowDown();
  }
  if (payload.key === KEY_ARROW_UP) {
    return CommandPaletteMessage.PressedArrowUp();
  }
  if (payload.key === KEY_ENTER) {
    return CommandPaletteMessage.PressedEnter();
  }
  return undefined;
}

export const CommandPalette = Html.component({
  name: "CommandPalette",
  props: CommandPaletteProps,
  model: CommandPaletteModelSchema,
  message: CommandPaletteMessage,
  events: CommandPaletteEvents,
}).make({
  init: ($) => $.set(initialModel()).run(HtmlCommand.focus(InputRef, silent)),
  subscriptions: () => [
    HtmlSubscription.keySequences([
      {
        key: KEY_ESCAPE,
        message: CommandPaletteMessage.Dismissed(),
        whileTyping: true,
      },
    ]),
  ],
  update: {
    UpdatedQuery: ($, { query }) => $.set({ ...$.model, query, active: INITIAL_INDEX }),
    PressedArrowDown: ($) => {
      const commands = visibleCommands($.model.query, $.props.hasTrip, $.props.hasFlights);
      if (commands.length === 0) {
        return $.model;
      }
      const active = wrappedNextActive($.model.active, commands.length, ACTIVE_STEP_DOWN);
      return $.set({ ...$.model, active }).run(scrollToOption(active));
    },
    PressedArrowUp: ($) => {
      const commands = visibleCommands($.model.query, $.props.hasTrip, $.props.hasFlights);
      if (commands.length === 0) {
        return $.model;
      }
      const active = wrappedNextActive($.model.active, commands.length, ACTIVE_STEP_UP);
      return $.set({ ...$.model, active }).run(scrollToOption(active));
    },
    PressedEnter: ($) => {
      const commands = visibleCommands($.model.query, $.props.hasTrip, $.props.hasFlights);
      if (commands.length === 0) {
        return $.model;
      }
      const index = clampActive($.model.active, commands.length);
      const command = commands[index];
      if (command === undefined) {
        return $.model;
      }
      return $.emit(CommandPaletteEvents.Run({ id: command.id }));
    },
    ClickedCommand: ($, { id }) => {
      const commands = visibleCommands($.model.query, $.props.hasTrip, $.props.hasFlights);
      const command = commands.find((candidate) => candidate.id === id);
      if (command === undefined) {
        return $.model;
      }
      return $.emit(CommandPaletteEvents.Run({ id: command.id }));
    },
    MovedFocus: ($, { target }) =>
      target === TAB_TARGET_INPUT
        ? $.run(HtmlCommand.focus(InputRef, silent))
        : $.run(HtmlCommand.focus(ListRef, silent)),
    Dismissed: ($) => $.emit(CommandPaletteEvents.Close()),
  },
  view: (h, model) => {
    const groups = visibleGroups(model.query, h.props.hasTrip, h.props.hasFlights);
    const commands = groups.flatMap((bucket) => bucket.commands);
    const activeIndex = clampActive(model.active, commands.length);
    const hasResults = commands.length > 0;
    let flatIndex = 0;

    const groupViews = groups.map((bucket) => {
      const startIndex = flatIndex;
      flatIndex += bucket.commands.length;
      const headingId = groupHeadingId(bucket.group);
      return h.div
        .key(bucket.group)
        .class("wb-palette__group")
        .attrs({ role: "group", "aria-labelledby": headingId })
        .children(
          h.div.class("wb-palette__group-heading").attr("id", headingId).children(bucket.group),
          bucket.commands.map((command, offset) => {
            const index = startIndex + offset;
            const isActive = index === activeIndex;
            return h.button
              .key(command.id)
              .attr("type", "button")
              .attr("role", "option")
              .attr("id", optionId(index))
              .attr("tabindex", "-1")
              .attr("aria-selected", isActive ? "true" : "false")
              .class("wb-palette__command", isActive && "is-active")
              .ref(OptionRef.at(optionId(index)))
              .on("click", CommandPaletteMessage.ClickedCommand({ id: command.id }))
              .children(
                h.span
                  .class("wb-palette__icon")
                  .attr("aria-hidden", "true")
                  .children(
                    command.commandId !== undefined
                      ? renderCommandIcon(h, command.commandId)
                      : renderLensIcon(h, command.lensId ?? "search"),
                  ),
                h.span
                  .class("wb-palette__text")
                  .children(
                    h.span.class("wb-palette__title").children(command.title),
                    h.span.class("wb-palette__subtitle").children(command.subtitle),
                  ),
                command.shortcut !== undefined
                  ? h.kbd.class("wb-palette__kbd").children(formatShortcut(command.shortcut))
                  : isActive
                    ? h.kbd.class("wb-palette__kbd wb-palette__kbd--enter").children("↵")
                    : null,
              );
          }),
        );
    });

    const activeCommand = activeIndex >= 0 ? commands[activeIndex] : undefined;

    const input = h.input
      .class("wb-palette__input")
      .ref(InputRef)
      .attr("type", "text")
      .attr("placeholder", PLACEHOLDER)
      .attr("aria-label", INPUT_LABEL)
      .attr("role", "combobox")
      .attr("aria-autocomplete", "list")
      .attr("aria-expanded", "true")
      .attr("aria-controls", LIST_ID)
      .attr(
        "aria-activedescendant",
        activeCommand !== undefined ? optionId(activeIndex) : undefined,
      )
      .attr("autocomplete", "off")
      .attr("autocapitalize", "off")
      .attr("spellcheck", "false")
      .value(model.query)
      .on("input", ({ value }) => CommandPaletteMessage.UpdatedQuery({ query: value }))
      .on("keydown", (payload) => paletteKeyMessage(TAB_TARGET_INPUT, payload), {
        preventDefault: true,
      });

    const emptyState = hasResults
      ? null
      : h.p.class("wb-palette__empty").attr("role", "status").children(EMPTY_MESSAGE);

    return h.div.class("wb-palette").children(
      h.div
        .class("wb-palette__backdrop")
        .attr("aria-hidden", "true")
        .on("click", CommandPaletteMessage.Dismissed()),
      h.div
        .class("wb-palette__dialog")
        .attrs({
          role: "dialog",
          "aria-modal": "true",
          "aria-label": DIALOG_LABEL,
        })
        .children(
          h.div.class("wb-palette__search").children(
            h.svg
              .attrs({
                width: "16",
                height: "16",
                viewBox: "0 0 16 16",
                fill: "none",
                stroke: "currentColor",
                "stroke-width": "1.6",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                "aria-hidden": "true",
              })
              .class("wb-palette__search-icon")
              .children(
                h.circle.attrs({ cx: "7", cy: "7", r: "4.6" }),
                h.path.attrs({ d: "M10.5 10.5 13.6 13.6" }),
              ),
            input,
            h.button
              .attr("type", "button")
              .class("wb-palette__close")
              .attr("aria-label", CLOSE_LABEL)
              .attr("title", CLOSE_LABEL)
              .on("click", CommandPaletteMessage.Dismissed())
              .children(h.kbd.class("wb-palette__esc-kbd").children("Esc")),
          ),
          h.div.class("wb-palette__results").children(
            h.div
              .class("wb-palette__list")
              .ref(ListRef)
              .attrs({
                id: LIST_ID,
                role: "listbox",
                "aria-label": LIST_LABEL,
                tabindex: "0",
              })
              .on("keydown", (payload) => paletteKeyMessage(TAB_TARGET_LIST, payload), {
                preventDefault: true,
              })
              .children(groupViews),
            emptyState,
          ),
          h.footer
            .class("wb-palette__footer")
            .attr("aria-hidden", "true")
            .children(
              h.span
                .class("wb-palette__hint")
                .children(h.kbd.class("wb-palette__kbd").children("↑↓"), "Navigate"),
              h.span
                .class("wb-palette__hint")
                .children(h.kbd.class("wb-palette__kbd").children("↵"), "Run"),
              h.span
                .class("wb-palette__hint")
                .children(h.kbd.class("wb-palette__kbd").children("Esc"), "Close"),
            ),
        ),
    );
  },
});
