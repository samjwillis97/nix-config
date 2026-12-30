import { Effect, Stream } from "effect";
import { Mount } from "effect/ui";
import { buildLiveHighlightRuns } from "../livingLine.ts";
import { formatMoney } from "../fx.ts";
import { HERE_ATTRIBUTION_URL, isUsingHereLocation } from "../location.ts";
import { photonAttributionUrl } from "../photon.ts";
import { parseMapUrl } from "../recognize.ts";
import { parseInlineCost, type SmartToken } from "../smartTime.ts";
import {
  buildFlightSearchLinks,
  buildHotelSearchLinks,
  deriveFlightSearchContext,
  deriveStaySearchContext,
} from "../travelLinks.ts";
import {
  draftCostLabel,
  entryKindLabel,
  formatDuration,
  formatNightsLabel,
  stayNightsCount,
  suggestionChipLabel,
  suggestionChipValue,
} from "./display.ts";
import { draftClashesFor } from "./gaps.ts";
import {
  detectInlineSlashQuery,
  draftOf,
  filteredSuggestionsForDraft,
  filterSlashCommands,
  findEntry,
  findPlace,
  smartForDraft,
} from "./helpers.ts";
import { atResultsFor } from "./places.ts";
import {
  renderCalendarIcon,
  renderExternalLinkIcon,
  renderKindIcon,
  renderModeIcon,
} from "./icons.ts";
import { mapUrlChipLabel } from "./actions.ts";
import {
  AFTER_ZONE_PREFIX,
  CAPTURE_SOURCE_PREFIX,
  CaptureInputRef,
  ClosePopoverOnOutsideClick,
  KEY_ARROW_DOWN,
  KEY_ARROW_UP,
  KEY_BACKSPACE,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_TAB,
  LivingOutlineMessage,
  NO_SLASH_INDEX,
  PopoverInputRef,
  SLASH_EMPTY_LABEL,
  SLASH_MENU_LABEL,
  SOFT_TIME_OPTIONS,
  SyncLiveBackdropScroll,
  TRANSIT_MODE_LABELS,
  TRANSIT_MODE_OPTIONS,
  type LivingOutlineMessageValue,
  type OutlineFormNode,
  type OutlineNode,
  type OutlineViewState,
} from "./types.ts";

// Keep keyboard focus inside the capture input after submitting with Enter for rapid-fire entry.
const KeepCaptureFocusOnEnter = Mount.makeStream(
  "LivingOutline.KeepCaptureFocusOnEnter",
  {},
  (wrap: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>(() =>
      Effect.gen(function* () {
        const doc = wrap.ownerDocument;
        const abort = new AbortController();
        let rafId: number | null = null;
        wrap.addEventListener(
          "keydown",
          (event) => {
            if (
              event.key !== KEY_ENTER ||
              event.isComposing ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              event.shiftKey
            ) {
              return;
            }
            const zone = wrap.dataset.captureZone ?? "";
            if (zone.startsWith(AFTER_ZONE_PREFIX)) {
              return;
            }
            const target = event.target;
            if (!(target instanceof HTMLInputElement)) {
              return;
            }
            if (
              wrap.querySelector(".wb-out__slash-menu") !== null ||
              wrap.querySelector(".wb-out__at-menu") !== null
            ) {
              return;
            }
            if (target.value.trim() === "" && wrap.querySelector(".wb-out__pill--place") === null) {
              return;
            }
            if (rafId !== null) {
              cancelAnimationFrame(rafId);
            }
            rafId = requestAnimationFrame(() => {
              rafId = null;
              const active = doc.activeElement;
              if (active !== null && active !== doc.body && active !== doc.documentElement) {
                return;
              }
              const input = wrap.querySelector<HTMLInputElement>(".wb-out__capture-input");
              input?.focus({ preventScroll: true });
            });
          },
          { capture: true, signal: abort.signal },
        );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (rafId !== null) {
              cancelAnimationFrame(rafId);
            }
            abort.abort();
          }),
        );
      }),
    ),
);

export function createCaptureRenderers(state: OutlineViewState) {
  const { h, model, trip } = state;

  const renderAtMenu = (source: string, inRow: boolean): OutlineNode | null => {
    const at = model.at;
    if (at === null || at.source !== source) {
      return null;
    }
    const { results, loading, loaded, error } = atResultsFor(trip, at, source);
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
                            h.span.class("wb-out__at-name").children(result.name),
                            result.address !== "" &&
                              h.span.class("wb-out__at-addr").children(result.address),
                          ),
                        h.span
                          .class("wb-out__at-origin")
                          .children(result.origin === "local" ? "Saved" : "Online"),
                      ),
                  );
              }),
            )
          : null,
        loading
          ? h.p.class("wb-out__at-status").attr("role", "status").children("Searching nearby…")
          : null,
        error !== null ? h.p.class("wb-out__at-error").attr("role", "alert").children(error) : null,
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
          h.a
            .class("wb-out__at-attr")
            .attr(
              "href",
              isUsingHereLocation(results) ? HERE_ATTRIBUTION_URL : photonAttributionUrl(),
            )
            .attr("target", "_blank")
            .attr("rel", "noreferrer noopener")
            .children(isUsingHereLocation(results) ? "© HERE" : "Map data"),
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
                .on("click", LivingOutlineMessage.RequestedPhotonSearch({ source }))
                .children("Search online")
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
      .attr("title", token.dismissed ? `Re-enable “${token.raw}”` : `Dismiss “${token.raw}”`)
      .attr(
        "aria-label",
        token.dismissed ? `Re-enable smart token ${token.raw}` : `Dismiss smart token ${token.raw}`,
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
    const linkedPlace = draft.placeId !== "" ? findPlace(trip, draft.placeId) : undefined;
    const placeLabel = draft.pendingPlace?.name ?? linkedPlace?.name ?? "";
    const mapParsed = parseMapUrl(draft.text);
    const inlineCost = parseInlineCost(draft.text);
    const smart = smartForDraft(draft);
    const suggestions = filteredSuggestionsForDraft(draft, trip.currency, smart);
    const draftClashes = draftClashesFor(trip, zone, draft, smart);
    const atOpen = model.at !== null && model.at.source === source;
    const slash = atOpen ? null : detectInlineSlashQuery(draft.text, draft.cursor);
    const slashMenuOpen = slash !== null && !model.slashDismissed;
    const slashCommands = slashMenuOpen ? filterSlashCommands(slash.query) : [];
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
                        .class("wb-out__slash-option", isActive && "is-active")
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
                            .children(
                              command.iconKind === "day"
                                ? renderCalendarIcon(h, "14", "wb-kind-icon")
                                : renderKindIcon(h, command.iconKind, "14"),
                            ),
                          h.span
                            .class("wb-out__slash-text")
                            .children(
                              h.span.class("wb-out__slash-title").children(command.title),
                              h.span.class("wb-out__slash-sub").children(command.subtitle),
                            ),
                          h.span.class("wb-out__slash-shortcut").children(command.command),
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
          buildLiveHighlightRuns(text, trip.places, undefined, draft.dismissedTokenKeys).map(
            (run, idx) => {
              if (run.kind === "mention") {
                return h.mark
                  .key(`lm:${idx}`)
                  .class("wb-out__live-mention")
                  .children(`@${run.label}`);
              }
              if (run.kind === "smart") {
                return h.mark.key(`ls:${idx}`).class("wb-out__live-smart").children(run.text);
              }
              if (run.kind === "cost") {
                return h.mark.key(`lc:${idx}`).class("wb-out__live-cost").children(run.text);
              }
              return h.span.key(`lt:${idx}`).children(run.text);
            },
          ),
        );

    return h.div
      .key(`cap:${zone}`)
      .class("wb-out__capture-wrap", extraClass)
      .attr("data-capture-zone", zone)
      .onMount(KeepCaptureFocusOnEnter())
      .on("focusout", ({ within }) =>
        within ? undefined : LivingOutlineMessage.ClosedAtMenu({ source }),
      )
      .children(
        h.div.class("wb-out__capture-row").children(
          h.span.class("wb-out__capture-plus").attr("aria-hidden", "true").children("+"),
          h.div
            .class("wb-out__live-field")
            .onMount(SyncLiveBackdropScroll())
            .children(
              renderLiveHighlightBackdrop(draft.text, "wb-out__live-backdrop--capture"),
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
                    const isAtOpen = model.at !== null && model.at.source === source;
                    if (
                      key === KEY_ENTER ||
                      key === KEY_ESCAPE ||
                      (slashHasCommands && key === KEY_TAB) ||
                      (key === KEY_BACKSPACE &&
                        draft.text === "" &&
                        zone.startsWith(AFTER_ZONE_PREFIX)) ||
                      ((isAtOpen || slashHasCommands) &&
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
        smart.tokens.length > 0 ||
          draft.captureKind !== undefined ||
          placeLabel !== "" ||
          draft.time !== "" ||
          draft.softTime !== "" ||
          draft.durationMin !== null ||
          draft.costMinor !== null ||
          inlineCost !== null ||
          draft.booked ||
          draft.asGroup
          ? h.div.class("wb-out__capture-meta").children(
              draft.captureKind !== undefined
                ? h.span.class("wb-out__pill", "wb-out__pill--kind").children(
                    renderKindIcon(h, draft.captureKind, "11"),
                    entryKindLabel(draft.captureKind),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__pill-x")
                      .attr("aria-label", `Clear ${entryKindLabel(draft.captureKind)} type`)
                      .on("click", LivingOutlineMessage.ClearedCaptureKind({ zone }))
                      .children("×"),
                  )
                : null,
              smart.tokens.map((token) => renderSmartTokenChip(zone, token)),
              placeLabel !== ""
                ? h.span.class("wb-out__pill", "wb-out__pill--place").children(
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
                ? h.span.class("wb-out__pill", "wb-out__pill--time").children(draft.time)
                : null,
              draft.softTime !== ""
                ? h.span.class("wb-out__pill", "wb-out__pill--soft-time").children(draft.softTime)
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
                      .children(formatMoney(inlineCost.costMinor, inlineCost.costCurrency))
                  : null,
              draft.booked
                ? h.span.class("wb-out__pill", "wb-out__pill--booked").children("Booked")
                : null,
              draft.asGroup
                ? h.span.class("wb-out__pill", "wb-out__pill--soft-time").children("Option group")
                : null,
            )
          : null,
        mapParsed !== null || suggestions.length > 0
          ? h.div.class("wb-out__chips").children(
              mapParsed !== null
                ? h.button
                    .attr("type", "button")
                    .class("wb-out__chip", "wb-out__chip--place")
                    .on("click", LivingOutlineMessage.AppliedMapUrlToCapture({ zone }))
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
    if (model.popover._tag !== "Time" || model.popover.data.entryId !== entryId) {
      return null;
    }
    const data = model.popover.data;
    return h.form
      .class("wb-out__popover", "wb-out__popover--time")
      .attr("data-popover-for", `time:${entryId}`)
      .onMount(ClosePopoverOnOutsideClick())
      .on("submit", LivingOutlineMessage.SubmittedTimePopover())
      .children(
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Time"),
          h.input
            .attr("type", "time")
            .class("wb-out__field-input", "wb-out__field-input--time")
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
        h.label.class("wb-out__field", "wb-out__field--minutes").children(
          h.span.class("wb-out__field-label").children("Minutes"),
          h.input
            .attr("type", "number")
            .attr("min", "0")
            .attr("step", "1")
            .attr("placeholder", "90")
            .class("wb-out__field-input", "wb-out__field-input--minutes")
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
            h.button.attr("type", "submit").class("wb-out__btn-primary").children("Save"),
          ),
        data.error !== ""
          ? h.p.class("wb-out__error").attr("role", "alert").children(data.error)
          : null,
      );
  };

  const renderCostPopover = (entryId: string): OutlineFormNode | null => {
    if (model.popover._tag !== "Cost" || model.popover.data.entryId !== entryId) {
      return null;
    }
    const data = model.popover.data;
    const costEntry = findEntry(trip, entryId);
    const costCurrency = costEntry?.costCurrency ?? trip.currency;
    return h.form
      .class("wb-out__popover")
      .attr("data-popover-for", `cost:${entryId}`)
      .onMount(ClosePopoverOnOutsideClick())
      .on("submit", LivingOutlineMessage.SubmittedCostPopover())
      .children(
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children(`Cost (${costCurrency})`),
          h.input
            .attr("type", "text")
            .attr("inputmode", "decimal")
            .attr("placeholder", "0.00")
            .class("wb-out__field-input")
            .ref(PopoverInputRef.at(`cost:${entryId}`))
            .value(data.raw)
            .on("input", ({ value }) => LivingOutlineMessage.UpdatedCostPopover({ raw: value })),
        ),
        h.div
          .class("wb-out__pop-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClosedPopover())
              .children("Cancel"),
            h.button.attr("type", "submit").class("wb-out__btn-primary").children("Save"),
          ),
        data.error !== ""
          ? h.p.class("wb-out__error").attr("role", "alert").children(data.error)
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
      .attr("data-popover-for", `day:${dayId}`)
      .onMount(ClosePopoverOnOutsideClick())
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
            h.button.attr("type", "submit").class("wb-out__btn-primary").children("Save"),
          ),
      );
  };

  // Inline old-school @Place mention tag; synthetic trailing tags get clean leading space.

  const renderStayPopover = (entryId: string): OutlineFormNode | null => {
    if (model.popover._tag !== "Stay" || model.popover.data.entryId !== entryId) {
      return null;
    }
    const data = model.popover.data;
    const nights = stayNightsCount(data.date, data.endDate);
    const stayEntry = findEntry(trip, entryId);
    const baseStayCtx = deriveStaySearchContext(trip, stayEntry?.dayId ?? "");
    const stayLinks = buildHotelSearchLinks({
      ...baseStayCtx,
      ...(data.date !== "" ? { checkIn: data.date } : {}),
      ...(data.endDate !== "" ? { checkOut: data.endDate } : {}),
    });
    return h.form
      .class("wb-out__popover", "wb-out__popover--stay")
      .attr("data-popover-for", `stay:${entryId}`)
      .attr("aria-label", "Edit stay dates")
      .onMount(ClosePopoverOnOutsideClick())
      .on("submit", LivingOutlineMessage.SubmittedStayPopover())
      .children(
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Check-in"),
          h.input
            .attr("type", "date")
            .class("wb-out__field-input")
            .ref(PopoverInputRef.at(`stay:${entryId}`))
            .value(data.date)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedStayPopover({ field: "date", value }),
            ),
        ),
        h.label.class("wb-out__field").children(
          h.span.class("wb-out__field-label").children("Check-out"),
          h.input
            .attr("type", "date")
            .class("wb-out__field-input")
            .value(data.endDate)
            .on("input", ({ value }) =>
              LivingOutlineMessage.UpdatedStayPopover({ field: "endDate", value }),
            ),
        ),
        nights !== null && nights >= 1
          ? h.span.class("wb-out__pop-meta").children(formatNightsLabel(nights))
          : null,
        h.button
          .attr("type", "button")
          .class("wb-out__pop-toggle", data.booked && "is-active")
          .attr("aria-pressed", data.booked ? "true" : "false")
          .on("click", () =>
            LivingOutlineMessage.UpdatedStayPopover({
              field: "booked",
              value: data.booked ? "false" : "true",
            }),
          )
          .children(data.booked ? "Booked" : "Mark booked"),
        h.div
          .class("wb-out__pop-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClosedPopover())
              .children("Cancel"),
            h.button.attr("type", "submit").class("wb-out__btn-primary").children("Save"),
          ),
        stayLinks.length > 0
          ? h.div.class("wb-out__pop-search", "wb-out__search-row").children(
              h.span.class("wb-out__search-label").children("Search stays:"),
              stayLinks.map((link) =>
                h.a
                  .key(`popstay:${entryId}:${link.id}`)
                  .class("wb-out__search-link")
                  .attr("href", link.url)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .attr("title", link.hint)
                  .children(link.label, renderExternalLinkIcon(h, "10")),
              ),
            )
          : null,
        data.error !== ""
          ? h.p.class("wb-out__error").attr("role", "alert").children(data.error)
          : null,
      );
  };

  const renderTransitPopover = (entryId: string): OutlineFormNode | null => {
    if (model.popover._tag !== "Transit" || model.popover.data.entryId !== entryId) {
      return null;
    }
    const data = model.popover.data;
    const transitEntry = findEntry(trip, entryId);
    const flightCtx = deriveFlightSearchContext(trip, transitEntry?.dayId ?? "", transitEntry);
    const flightLinks =
      data.mode === "flight" || (flightCtx.from !== "" && flightCtx.to !== "")
        ? buildFlightSearchLinks(flightCtx)
        : [];
    return h.form
      .class("wb-out__popover", "wb-out__popover--transit")
      .attr("data-popover-for", `transit:${entryId}`)
      .attr("aria-label", "Edit transit details")
      .onMount(ClosePopoverOnOutsideClick())
      .on("submit", LivingOutlineMessage.SubmittedTransitPopover())
      .children(
        h.div
          .class("wb-out__mode-picker")
          .attr("role", "group")
          .attr("aria-label", "Transport mode")
          .children(
            TRANSIT_MODE_OPTIONS.map((mode) => {
              const isActive = data.mode === mode;
              return h.button
                .key(`mode:${mode}`)
                .attr("type", "button")
                .class("wb-out__mode-btn", isActive && "is-active")
                .attr("aria-pressed", isActive ? "true" : "false")
                .attr("title", TRANSIT_MODE_LABELS[mode])
                .on("click", () =>
                  LivingOutlineMessage.UpdatedTransitPopover({ field: "mode", value: mode }),
                )
                .children(
                  renderModeIcon(h, mode, "13", "wb-out__icon--mode"),
                  h.span.children(TRANSIT_MODE_LABELS[mode]),
                );
            }),
          ),
        h.div.class("wb-out__pop-row").children(
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Departure"),
            h.input
              .attr("type", "time")
              .class("wb-out__field-input", "wb-out__field-input--time")
              .ref(PopoverInputRef.at(`transit:${entryId}`))
              .value(data.time)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedTransitPopover({ field: "time", value }),
              ),
          ),
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Arrival"),
            h.input
              .attr("type", "time")
              .class("wb-out__field-input", "wb-out__field-input--time")
              .value(data.endTime)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedTransitPopover({ field: "endTime", value }),
              ),
          ),
          h.label.class("wb-out__field", "wb-out__field--grow").children(
            h.span.class("wb-out__field-label").children("Flight / train #"),
            h.input
              .attr("type", "text")
              .attr("placeholder", "TGV 9210 / LH 400")
              .class("wb-out__field-input", "wb-out__field-input--number")
              .value(data.number)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedTransitPopover({ field: "number", value }),
              ),
          ),
          h.button
            .attr("type", "button")
            .class("wb-out__pop-toggle", data.booked && "is-active")
            .attr("aria-pressed", data.booked ? "true" : "false")
            .on("click", () =>
              LivingOutlineMessage.UpdatedTransitPopover({
                field: "booked",
                value: data.booked ? "false" : "true",
              }),
            )
            .children(data.booked ? "Booked" : "Mark booked"),
        ),
        flightLinks.length > 0
          ? h.div.class("wb-out__pop-search", "wb-out__search-row").children(
              h.span.class("wb-out__search-label").children("Search flights:"),
              flightLinks.map((link) =>
                h.a
                  .key(`popflight:${entryId}:${link.id}`)
                  .class("wb-out__search-link")
                  .attr("href", link.url)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .attr("title", link.hint)
                  .children(link.label, renderExternalLinkIcon(h, "10")),
              ),
            )
          : null,
        h.div
          .class("wb-out__pop-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClosedPopover())
              .children("Cancel"),
            h.button.attr("type", "submit").class("wb-out__btn-primary").children("Save"),
          ),
        data.error !== ""
          ? h.p.class("wb-out__error").attr("role", "alert").children(data.error)
          : null,
      );
  };

  return {
    renderAtMenu,
    renderSmartTokenChip,
    renderCaptureRow,
    renderTimePopover,
    renderCostPopover,
    renderStayPopover,
    renderTransitPopover,
    renderDayPopover,
  };
}

export type CaptureRenderers = ReturnType<typeof createCaptureRenderers>;
