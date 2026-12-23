import { detectSlashQuery, filterCommands } from "../commands.ts";
import { buildLiveHighlightRuns } from "../livingLine.ts";
import { formatMoney } from "../fx.ts";
import { photonAttributionUrl } from "../photon.ts";
import { parseMapUrl } from "../recognize.ts";
import { parseInlineCost, type SmartToken } from "../smartTime.ts";
import {
  atResultsFor,
  draftClashesFor,
  draftCostLabel,
  draftOf,
  filteredSuggestionsForDraft,
  findPlace,
  formatDuration,
  smartForDraft,
  suggestionChipLabel,
  suggestionChipValue,
} from "./helpers.ts";
import { mapUrlChipLabel } from "./actions.ts";
import {
  AFTER_ZONE_PREFIX,
  CAPTURE_SOURCE_PREFIX,
  CaptureInputRef,
  KEY_ARROW_DOWN,
  KEY_ARROW_UP,
  KEY_BACKSPACE,
  KEY_ENTER,
  KEY_ESCAPE,
  LivingOutlineMessage,
  NO_SLASH_INDEX,
  PopoverInputRef,
  SLASH_EMPTY_LABEL,
  SLASH_MENU_LABEL,
  SOFT_TIME_OPTIONS,
  SyncLiveBackdropScroll,
  type OutlineFormNode,
  type OutlineNode,
  type OutlineViewState,
} from "./types.ts";

export function createCaptureRenderers(state: OutlineViewState) {
  const { h, model, trip } = state;

  const renderAtMenu = (source: string, inRow: boolean): OutlineNode | null => {
    const at = model.at;
    if (at === null || at.source !== source) {
      return null;
    }
    const { results, loading, loaded, error } = atResultsFor(
      trip,
      at,
      source,
    );
    const queryTrimmed = at.query.trim();
  
    return h.div
      .class("wb-out__at-menu", inRow && "wb-out__at-menu--row")
      .attr("role", "listbox")
      .attr("aria-label", "Place suggestions")
      .children(
        results.length > 0
          ? h.ul.class("wb-out__at-list").children(
              results.map((result, index) => {
                const isActive = index === at.activeIndex;
                return h.li
                  .key(result.id)
                  .attr("role", "option")
                  .attr("aria-selected", isActive ? "true" : "false")
                  .children(
                    h.button
                      .attr("type", "button")
                      .class("wb-out__at-option", isActive && "is-active")
                      // Keep focus in the input so focusout cannot remove the popup before click.
                      .on("pointerdown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on(
                        "click",
                        LivingOutlineMessage.PickedAtOption({
                          source,
                          result,
                        }),
                      )
                      .on("pointerenter", ({ pointerType }) =>
                        pointerType === "mouse"
                          ? LivingOutlineMessage.HoveredAtOption({ index })
                          : undefined,
                      )
                      .children(
                        h.span
                          .class("wb-out__at-text")
                          .children(
                            h.span
                              .class("wb-out__at-name")
                              .children(result.name),
                            result.address !== "" &&
                              h.span
                                .class("wb-out__at-addr")
                                .children(result.address),
                          ),
                        h.span
                          .class("wb-out__at-origin")
                          .children(
                            result.origin === "local" ? "Saved" : "Photon",
                          ),
                      ),
                  );
              }),
            )
          : null,
        loading
          ? h.p
              .class("wb-out__at-status")
              .attr("role", "status")
              .children("Searching nearby…")
          : null,
        error !== null
          ? h.p
              .class("wb-out__at-error")
              .attr("role", "alert")
              .children(error)
          : null,
        !loading && error === null && results.length === 0
          ? h.p
              .class("wb-out__at-status")
              .children(
                queryTrimmed === ""
                  ? "Type a place name (saved + online search)."
                  : loaded
                    ? `No nearby matches for “${queryTrimmed}”.`
                    : `No saved places match “${queryTrimmed}”.`,
              )
          : null,
        h.div.class("wb-out__at-foot").children(
          h.span.children(
            "via ",
            h.a
              .attr("href", photonAttributionUrl())
              .attr("target", "_blank")
              .attr("rel", "noreferrer noopener")
              .children("Photon"),
          ),
          queryTrimmed !== "" && !loading
            ? h.button
                .attr("type", "button")
                .class("wb-out__at-search-btn")
                .on("pointerdown", () => undefined, {
                  preventDefault: "always",
                })
                .on("mousedown", () => undefined, {
                  preventDefault: "always",
                })
                .on(
                  "click",
                  LivingOutlineMessage.RequestedPhotonSearch({ source }),
                )
                .children("Search Photon online")
            : null,
        ),
      );
  };
  
  const renderSmartTokenChip = (zone: string, token: SmartToken) =>
    h.button
      .key(`smart:${zone}:${token.key}`)
      .attr("type", "button")
      .class(
        "wb-out__smart-token",
        token.dismissed && "is-dismissed",
        token.confidence === "ambiguous" && "is-ambiguous",
      )
      .attr("aria-pressed", token.dismissed ? "false" : "true")
      .attr(
        "title",
        token.dismissed
          ? `Re-enable “${token.raw}”`
          : `Dismiss “${token.raw}”`,
      )
      .attr(
        "aria-label",
        token.dismissed
          ? `Re-enable smart token ${token.raw}`
          : `Dismiss smart token ${token.raw}`,
      )
      .on(
        "click",
        LivingOutlineMessage.ToggledCaptureSmartToken({
          zone,
          key: token.key,
        }),
      )
      .children(token.label);
  
  const renderCaptureRow = (
    zone: string,
    placeholder: string,
    extraClass?: string,
  ): OutlineNode => {
    const draft = draftOf(model, zone);
    const source = `${CAPTURE_SOURCE_PREFIX}${zone}`;
    const linkedPlace =
      draft.placeId !== "" ? findPlace(trip, draft.placeId) : undefined;
    const placeLabel = draft.pendingPlace?.name ?? linkedPlace?.name ?? "";
    const mapParsed = parseMapUrl(draft.text);
    const inlineCost = parseInlineCost(draft.text);
    const smart = smartForDraft(draft);
    const suggestions = filteredSuggestionsForDraft(
      draft,
      trip.currency,
      smart,
    );
    const draftClashes = draftClashesFor(trip, zone, draft, smart);
    const slash = detectSlashQuery(draft.text, draft.cursor);
    const slashMenuOpen = slash !== null && !model.slashDismissed;
    const slashCommands = slashMenuOpen
      ? filterCommands(slash.query, { hasTrip: true, slashOnly: true })
      : [];
    const slashHasCommands = slashCommands.length > 0;
    const activeSlashIndex = slashHasCommands
      ? model.slashIndex >= 0 && model.slashIndex < slashCommands.length
        ? model.slashIndex
        : 0
      : NO_SLASH_INDEX;
  
    const renderSlashMenu = () => {
      if (!slashMenuOpen) {
        return null;
      }
      return h.div
        .class("wb-out__slash-menu")
        .attr("role", "listbox")
        .attr("aria-label", SLASH_MENU_LABEL)
        .children(
          slashHasCommands
            ? h.ul.class("wb-out__slash-list").children(
                slashCommands.map((command, index) => {
                  const isActive = index === activeSlashIndex;
                  return h.li
                    .key(`slash:${zone}:${command.id}`)
                    .attr("role", "option")
                    .attr("aria-selected", isActive ? "true" : "false")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class(
                          "wb-out__slash-option",
                          isActive && "is-active",
                        )
                        // Keep focus in the input so focusout cannot remove the popup before click.
                        .on("pointerdown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on("mousedown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on(
                          "click",
                          LivingOutlineMessage.PickedSlashCommand({
                            zone,
                            id: command.id,
                          }),
                        )
                        .on("pointerenter", ({ pointerType }) =>
                          pointerType === "mouse"
                            ? LivingOutlineMessage.HoveredSlashOption({
                                index,
                              })
                            : undefined,
                        )
                        .children(
                          h.span
                            .class("wb-out__slash-emoji")
                            .attr("aria-hidden", "true")
                            .children(command.emoji),
                          h.span
                            .class("wb-out__slash-text")
                            .children(
                              h.span
                                .class("wb-out__slash-title")
                                .children(command.title),
                              h.span
                                .class("wb-out__slash-sub")
                                .children(command.subtitle),
                            ),
                          command.shortcut !== undefined
                            ? h.span
                                .class("wb-out__slash-shortcut")
                                .children(command.shortcut)
                            : null,
                        ),
                    );
                }),
              )
            : h.p.class("wb-out__slash-empty").children(SLASH_EMPTY_LABEL),
        );
    };
  
    // Mirrors @Place mentions and inline time tokens pixel-for-pixel behind the input caret.
    const renderLiveHighlightBackdrop = (text: string, extraClass?: string) =>
      h.span
        .class("wb-out__live-backdrop", extraClass)
        .attr("aria-hidden", "true")
        .children(
          buildLiveHighlightRuns(
            text,
            trip.places,
            undefined,
            draft.dismissedTokenKeys,
          ).map((run, idx) => {
            if (run.kind === "mention") {
              return h.mark
                .key(`lm:${idx}`)
                .class("wb-out__live-mention")
                .children(`@${run.label}`);
            }
            if (run.kind === "smart") {
              return h.mark
                .key(`ls:${idx}`)
                .class("wb-out__live-smart")
                .children(run.text);
            }
            return h.span.key(`lt:${idx}`).children(run.text);
          }),
        );
  
    return h.div
      .key(`cap:${zone}`)
      .class("wb-out__capture-wrap", extraClass)
      .on("focusout", ({ within }) =>
        within ? undefined : LivingOutlineMessage.ClosedAtMenu({ source }),
      )
      .children(
        h.div.class("wb-out__capture-row").children(
          h.span
            .class("wb-out__capture-plus")
            .attr("aria-hidden", "true")
            .children("+"),
          h.div
            .class("wb-out__live-field")
            .onMount(SyncLiveBackdropScroll())
            .children(
              renderLiveHighlightBackdrop(
                draft.text,
                "wb-out__live-backdrop--capture",
              ),
              h.input
                .attr("type", "text")
                .class("wb-out__capture-input", "wb-out__live-input")
                .ref(CaptureInputRef.at(zone))
                .attr("placeholder", placeholder)
                .attr("aria-label", placeholder)
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .value(draft.text)
                .on("input", ({ value, selectionStart }) =>
                  LivingOutlineMessage.UpdatedCapture({
                    zone,
                    text: value,
                    cursor: selectionStart ?? value.length,
                  }),
                )
                .on(
                  "keydown",
                  ({ key, composing, ctrl, meta, alt, shift }) => {
                    if (composing || ctrl || meta || alt || shift) {
                      return undefined;
                    }
                    const atOpen =
                      model.at !== null && model.at.source === source;
                    if (
                      key === KEY_ENTER ||
                      key === KEY_ESCAPE ||
                      (key === KEY_BACKSPACE &&
                        draft.text === "" &&
                        zone.startsWith(AFTER_ZONE_PREFIX)) ||
                      ((atOpen || slashHasCommands) &&
                        (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP))
                    ) {
                      return LivingOutlineMessage.PressedCaptureKey({
                        zone,
                        key,
                      });
                    }
                    return undefined;
                  },
                  { preventDefault: true },
                ),
            ),
          draft.text.trim() !== "" || placeLabel !== ""
            ? h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .on("click", LivingOutlineMessage.SubmittedCapture({ zone }))
                .children("Add")
            : null,
        ),
        renderSlashMenu(),
        draftClashes.length > 0
          ? h.div.class("wb-out__clash-line").children(
              draftClashes.map((clash, idx) =>
                h.span
                  .key(`draft-clash:${zone}:${idx}`)
                  .class("wb-out__clash-badge")
                  .attr("title", clash.hint !== "" ? clash.hint : clash.label)
                  .children(clash.label),
              ),
            )
          : null,
        smart.tokens.length > 0
          ? h.div
              .class("wb-out__smart-tokens")
              .children(
                smart.tokens.map((token) =>
                  renderSmartTokenChip(zone, token),
                ),
              )
          : null,
        placeLabel !== "" ||
          draft.time !== "" ||
          draft.softTime !== "" ||
          draft.durationMin !== null ||
          draft.costMinor !== null ||
          inlineCost !== null ||
          draft.booked ||
          draft.asGroup
          ? h.div.class("wb-out__capture-meta").children(
              placeLabel !== ""
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--place")
                    .children(
                      `@${placeLabel}`,
                      h.button
                        .attr("type", "button")
                        .class("wb-out__pill-x")
                        .attr("aria-label", `Remove ${placeLabel}`)
                        .on(
                          "click",
                          LivingOutlineMessage.ClearedCapturePlace({
                            zone,
                          }),
                        )
                        .children("×"),
                    )
                : null,
              draft.time !== ""
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--time")
                    .children(draft.time)
                : null,
              draft.softTime !== ""
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--soft-time")
                    .children(draft.softTime)
                : null,
              draft.durationMin !== null
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--time")
                    .children(`~${formatDuration(draft.durationMin)}`)
                : null,
              draft.costMinor !== null
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--cost")
                    .children(draftCostLabel(trip, draft))
                : inlineCost !== null
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--cost")
                      .children(
                        formatMoney(
                          inlineCost.costMinor,
                          inlineCost.costCurrency,
                        ),
                      )
                  : null,
              draft.booked
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--booked")
                    .children("Booked")
                : null,
              draft.asGroup
                ? h.span
                    .class("wb-out__pill", "wb-out__pill--soft-time")
                    .children("Option group")
                : null,
            )
          : null,
        mapParsed !== null || suggestions.length > 0
          ? h.div.class("wb-out__chips").children(
              mapParsed !== null
                ? h.button
                    .attr("type", "button")
                    .class("wb-out__chip", "wb-out__chip--place")
                    .on(
                      "click",
                      LivingOutlineMessage.AppliedMapUrlToCapture({ zone }),
                    )
                    .children(mapUrlChipLabel(mapParsed))
                : null,
              suggestions.map((suggestion) =>
                h.button
                  .key(`sug:${zone}:${suggestion.kind}`)
                  .attr("type", "button")
                  .class(
                    "wb-out__chip",
                    suggestion.kind === "booked" && "wb-out__chip--booked",
                    suggestion.kind === "hedge" && "wb-out__chip--warn",
                  )
                  .on(
                    "click",
                    LivingOutlineMessage.AppliedCaptureSuggestion({
                      zone,
                      kind: suggestion.kind,
                      value: suggestionChipValue(suggestion),
                    }),
                  )
                  .children(suggestionChipLabel(suggestion, trip.currency)),
              ),
            )
          : null,
        renderAtMenu(source, false),
      );
  };
  
  const renderTimePopover = (entryId: string): OutlineFormNode | null => {
    if (
      model.popover._tag !== "Time" ||
      model.popover.data.entryId !== entryId
    ) {
      return null;
    }
    const data = model.popover.data;
    return h.form
      .class("wb-out__popover")
      .on("submit", LivingOutlineMessage.SubmittedTimePopover())
      .children(
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Time"),
          h.input
            .attr("type", "time")
            .class("wb-out__field-input")
            .ref(PopoverInputRef.at(`time:${entryId}`))
            .value(data.time)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedTimePopover({
                field: "time",
                value,
              }),
            ),
        ),
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Part of day"),
          h.select
            .class("wb-out__field-select")
            .value(data.softTime)
            .on("change", ({ value }) =>
              LivingOutlineMessage.UpdatedTimePopover({
                field: "softTime",
                value,
              }),
            )
            .children(
              SOFT_TIME_OPTIONS.map((opt) =>
                h.option
                  .key(opt || "none")
                  .attr("value", opt)
                  .children(opt === "" ? "Any" : opt),
              ),
            ),
        ),
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Minutes"),
          h.input
            .attr("type", "number")
            .attr("min", "0")
            .attr("step", "1")
            .attr("placeholder", "90")
            .class("wb-out__field-input")
            .value(data.duration)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedTimePopover({
                field: "duration",
                value,
              }),
            ),
        ),
        h.div
          .class("wb-out__pop-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClosedPopover())
              .children("Cancel"),
            h.button
              .attr("type", "submit")
              .class("wb-out__btn-primary")
              .children("Save"),
          ),
        data.error !== ""
          ? h.p
              .class("wb-out__error")
              .attr("role", "alert")
              .children(data.error)
          : null,
      );
  };
  
  const renderCostPopover = (entryId: string): OutlineFormNode | null => {
    if (
      model.popover._tag !== "Cost" ||
      model.popover.data.entryId !== entryId
    ) {
      return null;
    }
    const data = model.popover.data;
    return h.form
      .class("wb-out__popover")
      .on("submit", LivingOutlineMessage.SubmittedCostPopover())
      .children(
        h.label.class("wb-out__field").children(
          h.span
            .class("wb-out__field-label")
            .children(`Cost (${trip.currency})`),
          h.input
            .attr("type", "text")
            .attr("inputmode", "decimal")
            .attr("placeholder", "0.00")
            .class("wb-out__field-input")
            .ref(PopoverInputRef.at(`cost:${entryId}`))
            .value(data.raw)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedCostPopover({ raw: value }),
            ),
        ),
        h.div
          .class("wb-out__pop-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClosedPopover())
              .children("Cancel"),
            h.button
              .attr("type", "submit")
              .class("wb-out__btn-primary")
              .children("Save"),
          ),
        data.error !== ""
          ? h.p
              .class("wb-out__error")
              .attr("role", "alert")
              .children(data.error)
          : null,
      );
  };
  
  const renderDayPopover = (dayId: string) => {
    if (model.popover._tag !== "Day" || model.popover.data.dayId !== dayId) {
      return null;
    }
    const data = model.popover.data;
    return h.form
      .class("wb-out__popover")
      .on("submit", LivingOutlineMessage.SubmittedDayPopover())
      .children(
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Date"),
          h.input
            .attr("type", "date")
            .class("wb-out__field-input")
            .ref(PopoverInputRef.at(`day:${dayId}`))
            .value(data.date)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedDayPopover({
                field: "date",
                value,
              }),
            ),
        ),
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Flex label"),
          h.input
            .attr("type", "text")
            .attr("placeholder", "3 nights")
            .class("wb-out__field-input")
            .value(data.flex)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedDayPopover({
                field: "flex",
                value,
              }),
            ),
        ),
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Note"),
          h.input
            .attr("type", "text")
            .attr("placeholder", "Day note…")
            .class("wb-out__field-input", "wb-out__field-input--wide")
            .value(data.note)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedDayPopover({
                field: "note",
                value,
              }),
            ),
        ),
        h.div
          .class("wb-out__pop-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClosedPopover())
              .children("Cancel"),
            h.button
              .attr("type", "submit")
              .class("wb-out__btn-primary")
              .children("Save"),
          ),
      );
  };
  
  // Inline old-school @Place mention tag; synthetic trailing tags get clean leading space.

  return {
    renderAtMenu,
    renderSmartTokenChip,
    renderCaptureRow,
    renderTimePopover,
    renderCostPopover,
    renderDayPopover,
  };
}

export type CaptureRenderers = ReturnType<typeof createCaptureRenderers>;
