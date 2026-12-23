import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import {
  filterCommands,
  type CommandGroup,
  type WaybookCommand,
} from "./commands.ts";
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
// Canonical group order keeps the palette predictable when results rank across groups.
const COMMAND_GROUP_ORDER: readonly CommandGroup[] = [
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

export const CommandPaletteEvents = UiSchema.TaggedEnum({
  Run: { id: Schema.String },
  Close: {},
});

interface CommandPaletteGroup {
  readonly group: CommandGroup;
  readonly commands: readonly WaybookCommand[];
}

function optionId(index: number): string {
  return `${OPTION_ID_PREFIX}${index}`;
}

function groupHeadingId(group: CommandGroup): string {
  return `${GROUP_ID_PREFIX}${group.toLowerCase()}`;
}

function initialModel(): CommandPaletteModel {
  return { query: EMPTY_QUERY, active: INITIAL_INDEX };
}

function buildCommandGroups(
  commands: readonly WaybookCommand[],
): CommandPaletteGroup[] {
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
  const matches = filterCommands(query, { hasTrip, hasFlights });
  if (query.trim() !== "") {
    if (matches.length === 0) {
      return [];
    }
    return [{ group: matches[0].group, commands: matches }];
  }
  return buildCommandGroups(matches);
}

function visibleCommands(
  query: string,
  hasTrip: boolean,
  hasFlights: boolean,
): WaybookCommand[] {
  return visibleGroups(query, hasTrip, hasFlights).flatMap(
    (bucket) => bucket.commands,
  );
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
function wrappedNextActive(
  active: number,
  count: number,
  step: number,
): number {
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
    UpdatedQuery: ($, { query }) =>
      $.set({ ...$.model, query, active: INITIAL_INDEX }),
    PressedArrowDown: ($) => {
      const commands = visibleCommands(
        $.model.query,
        $.props.hasTrip,
        $.props.hasFlights,
      );
      if (commands.length === 0) {
        return $.model;
      }
      const active = wrappedNextActive(
        $.model.active,
        commands.length,
        ACTIVE_STEP_DOWN,
      );
      return $.set({ ...$.model, active }).run(scrollToOption(active));
    },
    PressedArrowUp: ($) => {
      const commands = visibleCommands(
        $.model.query,
        $.props.hasTrip,
        $.props.hasFlights,
      );
      if (commands.length === 0) {
        return $.model;
      }
      const active = wrappedNextActive(
        $.model.active,
        commands.length,
        ACTIVE_STEP_UP,
      );
      return $.set({ ...$.model, active }).run(scrollToOption(active));
    },
    PressedEnter: ($) => {
      const commands = visibleCommands(
        $.model.query,
        $.props.hasTrip,
        $.props.hasFlights,
      );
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
      const commands = visibleCommands(
        $.model.query,
        $.props.hasTrip,
        $.props.hasFlights,
      );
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
    const groups = visibleGroups(
      model.query,
      h.props.hasTrip,
      h.props.hasFlights,
    );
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
          h.div
            .class("wb-palette__group-heading")
            .attr("id", headingId)
            .children(bucket.group),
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
              .on(
                "click",
                CommandPaletteMessage.ClickedCommand({ id: command.id }),
              )
              .children(
                h.span
                  .class("wb-palette__emoji")
                  .attr("aria-hidden", "true")
                  .children(command.emoji),
                h.span
                  .class("wb-palette__text")
                  .children(
                    h.span.class("wb-palette__title").children(command.title),
                    h.span
                      .class("wb-palette__subtitle")
                      .children(command.subtitle),
                  ),
                command.shortcut !== undefined
                  ? h.kbd.class("wb-palette__kbd").children(command.shortcut)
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
      .on("input", ({ value }) =>
        CommandPaletteMessage.UpdatedQuery({ query: value }),
      )
      .on(
        "keydown",
        (payload) => paletteKeyMessage(TAB_TARGET_INPUT, payload),
        { preventDefault: true },
      );

    const emptyState = hasResults
      ? null
      : h.p
          .class("wb-palette__empty")
          .attr("role", "status")
          .children(EMPTY_MESSAGE);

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
          h.div.class("wb-palette__search").children(input),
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
              .on(
                "keydown",
                (payload) => paletteKeyMessage(TAB_TARGET_LIST, payload),
                { preventDefault: true },
              )
              .children(groupViews),
            emptyState,
          ),
        ),
    );
  },
});
