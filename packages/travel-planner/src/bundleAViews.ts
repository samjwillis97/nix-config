// Pure Calm Notion Canvas render helpers for Bundle A: printable offline dossier,
// export controls, offline Ticket/QR viewer, country cheat-sheet, and field card overlays.
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  buildFieldCardDisplay,
  detectTripCountries,
  FIELD_CARD_PRESETS,
  listAllCountryGuides,
  type CountryEssential,
  type FieldCardCategory,
  type FieldCardDisplay,
} from "./countryGuide.ts";
import { buildPrintDossierData, countGpxWaypoints, countIcsEvents } from "./exportFormats.ts";
import { renderQrSvg } from "./qr.ts";
import type { Trip } from "./types.ts";
import { formatVaultBytes } from "./vault.ts";

export type BundleABuilder<Msg, Props = unknown> = View.WithTags<Msg, Props, Html.Elements>;

export type FieldGuideTab = "countries" | "card";
export type TicketQrMode = "ref" | "url";

interface TicketAttachmentView {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly objectUrl: string;
  readonly previewable: boolean;
}

export interface TicketModalView {
  readonly entryId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly refText: string;
  readonly sourceUrl: string;
  readonly qrMode: TicketQrMode;
  readonly attachments: readonly TicketAttachmentView[];
}

const CATEGORY_OPTIONS: ReadonlyArray<{ value: FieldCardCategory; label: string }> = [
  { value: "allergy", label: "Allergy" },
  { value: "dietary", label: "Dietary" },
  { value: "medical", label: "Medical" },
  { value: "emergency", label: "Emergency" },
];

const WATER_LABELS: Record<CountryEssential["tapWater"], string> = {
  safe: "Tap water safe",
  caution: "Use caution",
  avoid: "Drink bottled",
};

function monoIcon<Msg, Props>(
  h: BundleABuilder<Msg, Props>,
  size: number,
  className: string,
  ...paths: ReadonlyArray<string>
) {
  return h.svg
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class(className)
    .children(...paths.map((d) => h.path.attr("d", d)));
}

function qrDataUrl(value: string, sizePx = 220): string | null {
  const svg = renderQrSvg(value, { sizePx, marginModules: 4, fg: "#111111", bg: "#ffffff" });
  if (svg === null) {
    return null;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function formatGeneratedShort(iso: string): string {
  return iso.slice(0, 10);
}

function formatEmergencySummary(country: CountryEssential): string {
  const parts: string[] = [];
  if (country.emergency.unified) {
    parts.push(`Emergency ${country.emergency.unified}`);
  }
  parts.push(`Police ${country.emergency.police}`);
  parts.push(`Ambulance ${country.emergency.ambulance}`);
  parts.push(`Fire ${country.emergency.fire}`);
  return parts.join(" · ");
}

// Renders the hidden-on-screen printable offline backup dossier revealed by @media print.
export function renderPrintDossier<Msg, Props>(h: BundleABuilder<Msg, Props>, trip: Trip) {
  const dossier = buildPrintDossierData(trip);
  const countries = detectTripCountries(trip);
  const fieldCardDisplay = trip.fieldCard ? buildFieldCardDisplay(trip.fieldCard, countries) : null;

  return h.article
    .class("wb-print-dossier")
    .attrs({ "aria-hidden": "true" })
    .children(
      h.header
        .class("wb-print-head")
        .children(
          h.p.class("wb-print-kicker").children("Waybook Offline Dossier"),
          h.h1.class("wb-print-title").children(dossier.title),
          h.div
            .class("wb-print-meta")
            .children(
              h.span(dossier.timeframe),
              dossier.dateRange ? h.span(dossier.dateRange) : null,
              h.span(dossier.durationLabel),
              h.span(`Currency: ${dossier.currency}`),
              h.span(`Generated ${formatGeneratedShort(dossier.generatedAtIso)}`),
            ),
        ),
      fieldCardDisplay &&
        h.section
          .class("wb-print-summary wb-print-field-card")
          .children(
            h.h2
              .class("wb-print-section-title")
              .children(`Traveler Card · ${fieldCardDisplay.badge}`),
            h.p.class("wb-print-field-card__headline").children(fieldCardDisplay.headline),
            fieldCardDisplay.detail
              ? h.p.class("wb-print-field-card__detail").children(fieldCardDisplay.detail)
              : null,
          ),
      countries.length > 0 &&
        h.section.class("wb-print-summary wb-print-countries").children(
          h.h2.class("wb-print-section-title").children("Emergency Numbers & Essentials"),
          h.div.class("wb-print-country-grid").children(
            countries.map((country) =>
              h.div
                .key(`pc:${country.code}`)
                .class("wb-print-country-cell")
                .children(
                  h.strong
                    .class("wb-print-country-name")
                    .children(`${country.name} (${country.code})`),
                  h.span
                    .class("wb-print-country-line wb-print-mono")
                    .children(formatEmergencySummary(country)),
                  h.span
                    .class("wb-print-country-line")
                    .children(
                      `${country.plugs} · ${WATER_LABELS[country.tapWater]} · ${country.currency}`,
                    ),
                ),
            ),
          ),
        ),
      h.section
        .class("wb-print-summary")
        .children(
          h.h2.class("wb-print-section-title").children("Budget Summary"),
          h.div
            .class("wb-print-budget")
            .children(
              h.div
                .class("wb-print-budget-cell")
                .children(
                  h.span.class("wb-print-budget-label").children("Booked"),
                  h.span.class("wb-print-budget-value").children(dossier.budget.bookedFormatted),
                ),
              h.div
                .class("wb-print-budget-cell")
                .children(
                  h.span.class("wb-print-budget-label").children("Planned"),
                  h.span.class("wb-print-budget-value").children(dossier.budget.plannedFormatted),
                ),
              h.div
                .class("wb-print-budget-cell")
                .children(
                  h.span.class("wb-print-budget-label").children("Ideas"),
                  h.span.class("wb-print-budget-value").children(dossier.budget.ideasFormatted),
                ),
            ),
          dossier.budget.unconvertedCount > 0
            ? h.p
                .class("wb-print-budget-note")
                .children(
                  `${dossier.budget.unconvertedCount} unconverted item(s) missing FX rate for: ${dossier.budget.missingCurrencies.join(", ")}`,
                )
            : null,
        ),
      dossier.confirmations.length > 0 &&
        h.section.class("wb-print-confirmations").children(
          h.h2.class("wb-print-section-title").children("Confirmations & Bookings"),
          h.table.class("wb-print-conf-table").children(
            h.thead(h.tr(h.th("Ref"), h.th("Item"), h.th("When"), h.th("Place"), h.th("Cost"))),
            h.tbody(
              dossier.confirmations.map((conf) =>
                h.tr
                  .key(`conf:${conf.entryId}`)
                  .class("wb-print-conf-row")
                  .children(
                    h.td(conf.number ? h.span.class("wb-print-ref").children(conf.number) : "—"),
                    h.td(
                      h.strong(conf.title),
                      conf.booked
                        ? h
                            .span(" ")
                            .children(
                              h.span
                                .class("wb-print-badge wb-print-badge--booked")
                                .children("Booked"),
                            )
                        : null,
                    ),
                    h.td(
                      h.span
                        .class("wb-print-mono")
                        .children(
                          [conf.date, conf.time, conf.zone].filter(Boolean).join(" ") ||
                            conf.dayLabel ||
                            "—",
                        ),
                    ),
                    h.td(
                      [conf.placeName, conf.address].filter(Boolean).join(", ") || "—",
                      conf.coords ? h.div.class("wb-print-coords").children(conf.coords) : null,
                    ),
                    h.td(h.span.class("wb-print-cost").children(conf.costFormatted ?? "—")),
                  ),
              ),
            ),
          ),
        ),
      dossier.days.map((day) =>
        h.section
          .key(`pday:${day.dayId}`)
          .class("wb-print-day")
          .children(
            h.header
              .class("wb-print-day-head")
              .children(
                h.h2.class("wb-print-day-title").children(day.title),
                day.date ? h.span.class("wb-print-day-date").children(day.date) : null,
              ),
            day.note ? h.p.class("wb-print-day-note").children(day.note) : null,
            day.stops.length === 0
              ? h.p.class("wb-print-day-note").children("No scheduled stops.")
              : h.ol.class("wb-print-stops").children(
                  day.stops.map((stop) => {
                    const placeLine =
                      stop.placeName && stop.toPlaceName
                        ? `${stop.placeName} → ${stop.toPlaceName}`
                        : (stop.placeName ?? stop.toPlaceName ?? "");
                    const metaParts = [
                      placeLine,
                      stop.address,
                      stop.coords,
                      stop.costFormatted,
                    ].filter((part): part is string => Boolean(part));
                    return h.li
                      .key(`pstop:${stop.entryId}`)
                      .class("wb-print-stop")
                      .children(
                        h.div
                          .class("wb-print-stop-aside")
                          .children(
                            stop.time
                              ? h.span
                                  .class("wb-print-time")
                                  .children(
                                    stop.endTime ? `${stop.time}–${stop.endTime}` : stop.time,
                                  )
                              : h.span
                                  .class("wb-print-time")
                                  .children(stop.number ? `#${stop.number}` : "•"),
                            stop.zone ? h.span.class("wb-print-zone").children(stop.zone) : null,
                          ),
                        h.div
                          .class("wb-print-stop-body")
                          .children(
                            h.div
                              .class("wb-print-stop-title-row")
                              .children(
                                h.span.class("wb-print-stop-title").children(stop.title),
                                stop.booked
                                  ? h.span
                                      .class("wb-print-badge wb-print-badge--booked")
                                      .children("Booked")
                                  : null,
                                stop.bookingRef
                                  ? h.span.class("wb-print-ref").children(stop.bookingRef)
                                  : null,
                              ),
                            metaParts.length > 0
                              ? h.p.class("wb-print-stop-meta").children(metaParts.join(" · "))
                              : null,
                            stop.note ? h.p.class("wb-print-stop-note").children(stop.note) : null,
                          ),
                      );
                  }),
                ),
          ),
      ),
      h.footer
        .class("wb-print-footer")
        .children(
          `Offline backup exported from Waybook · ${dossier.title} · ${formatGeneratedShort(dossier.generatedAtIso)}`,
        ),
    );
}

// Renders the 4-button "Export & Offline Backup" section inside Trip settings.
export function renderExportSection<Msg, Props>(
  h: BundleABuilder<Msg, Props>,
  trip: Trip,
  busy: boolean,
  messages: {
    onExportIcs: Msg;
    onExportGpx: Msg;
    onPrintDossier: Msg;
    onExportJson: Msg;
    onOpenFieldGuide: Msg;
  },
) {
  const icsCount = countIcsEvents(trip);
  const gpxCount = countGpxWaypoints(trip);
  const countries = detectTripCountries(trip);
  const icsDetail =
    icsCount > 0 ? `${icsCount} ${icsCount === 1 ? "event" : "events"}` : "No dated events";
  const gpxDetail =
    gpxCount > 0 ? `${gpxCount} ${gpxCount === 1 ? "waypoint" : "waypoints"}` : "No mapped places";

  const exportBtn = (
    key: string,
    title: string,
    detail: string,
    msg: Msg,
    paths: ReadonlyArray<string>,
    disabled = false,
  ) =>
    h.button
      .key(key)
      .attr("type", "button")
      .class("wb-export-btn")
      .disabled(busy || disabled)
      .on("click", msg)
      .children(
        h.span.class("wb-export-btn__icon").children(monoIcon(h, 16, "wb-bundle-svg", ...paths)),
        h.span
          .class("wb-export-btn__text")
          .children(
            h.span.class("wb-export-btn__title").children(title),
            h.span.class("wb-export-btn__detail").children(detail),
          ),
      );

  return h.section
    .class("wb-export-section")
    .attrs({ "data-wb-export-section": "", "aria-label": "Export and offline backup" })
    .children(
      h.div.class("wb-export-section__head").children(
        h.h3.class("wb-export-section__title").children("Export & Offline Backup"),
        h.button
          .attr("type", "button")
          .class("wb-btn wb-btn--small")
          .on("click", messages.onOpenFieldGuide)
          .children(countries.length > 0 ? `Field guide (${countries.length})` : "Field guide"),
      ),
      h.div
        .class("wb-export-grid")
        .children(
          exportBtn(
            "ics",
            "Calendar (.ics)",
            icsDetail,
            messages.onExportIcs,
            [
              "M7 3v4M17 3v4M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z",
            ],
            icsCount === 0,
          ),
          exportBtn(
            "gpx",
            "Map / Organic Maps (.gpx)",
            gpxDetail,
            messages.onExportGpx,
            ["M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z", "M9 3v15M15 6v15"],
            gpxCount === 0,
          ),
          exportBtn(
            "print",
            "Print / Save PDF",
            "Offline itinerary dossier",
            messages.onPrintDossier,
            [
              "M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",
              "M6 14h12v7H6z",
            ],
          ),
          exportBtn("json", "Backup JSON", "Full portable snapshot", messages.onExportJson, [
            "M12 3v12M8 11l4 4 4-4",
            "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
          ]),
        ),
    );
}

// High-contrast Offline Ticket & QR Viewer overlay showing SVG QR, booking ref, and local vault files.
export function renderTicketViewerModal<Msg, Props>(
  h: BundleABuilder<Msg, Props>,
  ticket: TicketModalView,
  messages: {
    onClose: Msg;
    onCopy: (text: string) => Msg;
    onSwitchQrMode: (mode: TicketQrMode) => Msg;
    onRemoveAttachment: (id: string) => Msg;
  },
) {
  const hasRef = ticket.refText !== "";
  const hasUrl = ticket.sourceUrl !== "";
  const activeMode: TicketQrMode =
    ticket.qrMode === "url" && hasUrl ? "url" : hasRef ? "ref" : "url";
  const activeValue = activeMode === "url" ? ticket.sourceUrl : ticket.refText;
  const qrSrc = activeValue !== "" ? qrDataUrl(activeValue, 224) : null;

  return h.div
    .class("wb-bundle-overlay wb-ticket-overlay")
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": `Offline ticket and QR for ${ticket.title}`,
      "data-wb-ticket-overlay": "",
    })
    .on("keydown", ({ key }) => (key === "Escape" ? messages.onClose : undefined))
    .children(
      h.div.class("wb-bundle-overlay__panel wb-ticket-panel").children(
        h.header.class("wb-bundle-overlay__head").children(
          h.div
            .class("wb-bundle-overlay__titles")
            .children(
              h.span.class("wb-bundle-eyebrow").children("Offline ticket & QR"),
              h.h2.class("wb-bundle-overlay__title").children(ticket.title),
              ticket.subtitle !== ""
                ? h.p.class("wb-bundle-overlay__subtitle").children(ticket.subtitle)
                : null,
            ),
          h.button
            .attr("type", "button")
            .class("wb-bundle-close")
            .attr("aria-label", "Close ticket viewer")
            .on("click", messages.onClose)
            .children(monoIcon(h, 18, "wb-bundle-svg", "M6 6l12 12M18 6 6 18")),
        ),
        h.div.class("wb-ticket-body").children(
          activeValue !== "" &&
            h.section.class("wb-ticket-qr-card").children(
              hasRef &&
                hasUrl &&
                h.div
                  .class("wb-ticket-mode-tabs")
                  .attr("role", "tablist")
                  .children(
                    h.button
                      .attr("type", "button")
                      .class("wb-bundle-tab", activeMode === "ref" && "is-active")
                      .attr("role", "tab")
                      .attr("aria-selected", activeMode === "ref" ? "true" : "false")
                      .on("click", messages.onSwitchQrMode("ref"))
                      .children("Booking ref"),
                    h.button
                      .attr("type", "button")
                      .class("wb-bundle-tab", activeMode === "url" && "is-active")
                      .attr("role", "tab")
                      .attr("aria-selected", activeMode === "url" ? "true" : "false")
                      .on("click", messages.onSwitchQrMode("url"))
                      .children("Link QR"),
                  ),
              qrSrc !== null
                ? h.div.class("wb-ticket-qr-frame").children(
                    h.img.attrs({
                      src: qrSrc,
                      alt: `QR code for ${activeValue}`,
                      width: "224",
                      height: "224",
                      class: "wb-qr-img",
                    }),
                  )
                : h.p
                    .class("wb-bundle-hint")
                    .children("Value is too long for an offline Version 10 QR code."),
              h.div
                .class("wb-ticket-ref-block")
                .children(
                  h.span
                    .class("wb-ticket-ref-label")
                    .children(activeMode === "url" ? "Source URL" : "Booking reference"),
                  h.code.class("wb-ticket-ref-code").children(activeValue),
                  h.button
                    .attr("type", "button")
                    .class("wb-btn wb-btn--small wb-ticket-copy-btn")
                    .on("click", messages.onCopy(activeValue))
                    .children("Copy"),
                ),
            ),
          ticket.attachments.length > 0
            ? h.section.class("wb-ticket-vault").children(
                h.div
                  .class("wb-ticket-vault__head")
                  .children(
                    h.h3.class("wb-ticket-vault__title").children("Saved offline files"),
                    h.span.class("wb-bundle-hint").children("Stored offline on this device"),
                  ),
                h.ul.class("wb-ticket-vault__list").children(
                  ticket.attachments.map((att) =>
                    h.li
                      .key(`tatt:${att.id}`)
                      .class("wb-ticket-att")
                      .children(
                        att.previewable
                          ? h.img.attrs({
                              src: att.objectUrl,
                              alt: att.name,
                              class: "wb-ticket-att__img",
                            })
                          : null,
                        h.div
                          .class("wb-ticket-att__meta")
                          .children(
                            h.span.class("wb-ticket-att__name").children(att.name),
                            h.span
                              .class("wb-ticket-att__size")
                              .children(formatVaultBytes(att.sizeBytes)),
                          ),
                        h.div.class("wb-ticket-att__actions").children(
                          h.a
                            .class("wb-btn wb-btn--small")
                            .attrs({
                              href: att.objectUrl,
                              target: "_blank",
                              rel: "noopener noreferrer",
                            })
                            .children("Open"),
                          h.a
                            .class("wb-btn wb-btn--small")
                            .attrs({
                              href: att.objectUrl,
                              download: att.name,
                            })
                            .children("Download"),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small wb-sync-disable")
                            .on("click", messages.onRemoveAttachment(att.id))
                            .children("Remove"),
                        ),
                      ),
                  ),
                ),
              )
            : activeValue === ""
              ? h.p
                  .class("wb-bundle-hint")
                  .children("No booking reference or offline ticket attached yet.")
              : null,
        ),
        h.footer
          .class("wb-bundle-overlay__foot")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-btn wb-btn--primary")
              .on("click", messages.onClose)
              .children("Done"),
          ),
      ),
    );
}

// Offline Country Cheat-Sheet & Dietary / Allergy Field Card modal.
export function renderFieldGuideModal<Msg, Props>(
  h: BundleABuilder<Msg, Props>,
  props: {
    trip: Trip;
    tab: FieldGuideTab;
    selectedCountryCode: string;
    countrySearch: string;
    draftCategory: FieldCardCategory;
    draftHeadline: string;
    draftDetail: string;
    busy: boolean;
    savedMessage: string;
    onClose: Msg;
    onSelectTab: (tab: FieldGuideTab) => Msg;
    onSelectCountry: (code: string) => Msg;
    onSearchCountry: (value: string) => Msg;
    onApplyPreset: (presetId: string) => Msg;
    onChangeCategory: (category: FieldCardCategory) => Msg;
    onChangeHeadline: (value: string) => Msg;
    onChangeDetail: (value: string) => Msg;
    onSaveCard: Msg;
    onClearCard: Msg;
    onShowFullscreenCard: Msg;
  },
) {
  const detected = detectTripCountries(props.trip);
  const allCountries = listAllCountryGuides();
  const query = props.countrySearch.trim().toLowerCase();
  const matchingCountries =
    query === ""
      ? detected.length > 0
        ? detected
        : allCountries.slice(0, 12)
      : allCountries.filter(
          (c) => c.name.toLowerCase().includes(query) || c.code.toLowerCase().includes(query),
        );
  const activeCountry =
    allCountries.find((c) => c.code === props.selectedCountryCode) ??
    detected[0] ??
    matchingCountries[0] ??
    allCountries[0];
  const hasDraftHeadline = props.draftHeadline.trim() !== "";
  const hasSavedCard = props.trip.fieldCard !== undefined;

  return h.div
    .class("wb-bundle-overlay wb-guide-overlay")
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Country guide and safety card",
      "data-wb-field-guide": "",
    })
    .on("keydown", ({ key }) => (key === "Escape" ? props.onClose : undefined))
    .children(
      h.div.class("wb-bundle-overlay__panel wb-guide-panel").children(
        h.header.class("wb-bundle-overlay__head").children(
          h.div
            .class("wb-bundle-overlay__titles")
            .children(
              h.span.class("wb-bundle-eyebrow").children("Offline field guide"),
              h.h2.class("wb-bundle-overlay__title").children("Country & safety"),
            ),
          h.button
            .attr("type", "button")
            .class("wb-bundle-close")
            .attr("aria-label", "Close field guide")
            .on("click", props.onClose)
            .children(monoIcon(h, 18, "wb-bundle-svg", "M6 6l12 12M18 6 6 18")),
        ),
        h.div
          .class("wb-guide-tabs")
          .attr("role", "tablist")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-bundle-tab", props.tab === "countries" && "is-active")
              .attr("role", "tab")
              .attr("aria-selected", props.tab === "countries" ? "true" : "false")
              .on("click", props.onSelectTab("countries"))
              .children(detected.length > 0 ? `Countries (${detected.length})` : "Countries"),
            h.button
              .attr("type", "button")
              .class("wb-bundle-tab", props.tab === "card" && "is-active")
              .attr("role", "tab")
              .attr("aria-selected", props.tab === "card" ? "true" : "false")
              .on("click", props.onSelectTab("card"))
              .children("Safety / Allergy Card"),
          ),
        h.div.class("wb-guide-body").children(
          props.tab === "countries"
            ? h.div.class("wb-guide-countries").children(
                detected.length > 0 &&
                  h.div.class("wb-guide-detected").children(
                    h.span.class("wb-guide-label").children("On this trip"),
                    h.div.class("wb-guide-chip-row").children(
                      detected.map((country) =>
                        h.button
                          .key(`dc:${country.code}`)
                          .attr("type", "button")
                          .class(
                            "wb-guide-chip",
                            activeCountry.code === country.code && "is-active",
                          )
                          .on("click", props.onSelectCountry(country.code))
                          .children(`${country.code} · ${country.name}`),
                      ),
                    ),
                  ),
                h.div.class("wb-guide-search-row").children(
                  h.input
                    .attr("type", "search")
                    .class("wb-guide-input")
                    .attr("placeholder", "Search 48 bundled countries…")
                    .attr("aria-label", "Search countries")
                    .value(props.countrySearch)
                    .on("input", ({ value }) => props.onSearchCountry(value)),
                ),
                query !== "" &&
                  h.div.class("wb-guide-chip-row").children(
                    matchingCountries.length > 0
                      ? matchingCountries.slice(0, 12).map((country) =>
                          h.button
                            .key(`sc:${country.code}`)
                            .attr("type", "button")
                            .class(
                              "wb-guide-chip",
                              activeCountry.code === country.code && "is-active",
                            )
                            .on("click", props.onSelectCountry(country.code))
                            .children(`${country.code} · ${country.name}`),
                        )
                      : h.span.class("wb-bundle-hint").children("No matching country found."),
                  ),
                activeCountry &&
                  h.article
                    .key(`detail:${activeCountry.code}`)
                    .class("wb-country-card")
                    .children(
                      h.header
                        .class("wb-country-card__head")
                        .children(
                          h.h3.class("wb-country-card__title").children(activeCountry.name),
                          h.span
                            .class("wb-country-card__meta")
                            .children(`${activeCountry.code} · ${activeCountry.currency}`),
                        ),
                      h.div
                        .class("wb-country-emergency")
                        .children(
                          h.span.class("wb-guide-label").children("Emergency numbers"),
                          h.div
                            .class("wb-emergency-grid")
                            .children(
                              activeCountry.emergency.unified
                                ? h.div
                                    .class("wb-emergency-cell is-unified")
                                    .children(
                                      h.span.class("wb-emergency-label").children("Unified"),
                                      h.strong
                                        .class("wb-emergency-num")
                                        .children(activeCountry.emergency.unified),
                                    )
                                : null,
                              h.div
                                .class("wb-emergency-cell")
                                .children(
                                  h.span.class("wb-emergency-label").children("Police"),
                                  h.strong
                                    .class("wb-emergency-num")
                                    .children(activeCountry.emergency.police),
                                ),
                              h.div
                                .class("wb-emergency-cell")
                                .children(
                                  h.span.class("wb-emergency-label").children("Ambulance"),
                                  h.strong
                                    .class("wb-emergency-num")
                                    .children(activeCountry.emergency.ambulance),
                                ),
                              h.div
                                .class("wb-emergency-cell")
                                .children(
                                  h.span.class("wb-emergency-label").children("Fire"),
                                  h.strong
                                    .class("wb-emergency-num")
                                    .children(activeCountry.emergency.fire),
                                ),
                            ),
                        ),
                      h.dl
                        .class("wb-country-facts")
                        .children(
                          h.div
                            .class("wb-country-fact")
                            .children(h.dt("Power plugs"), h.dd(activeCountry.plugs)),
                          h.div
                            .class("wb-country-fact")
                            .children(
                              h.dt("Tap water"),
                              h.dd(
                                h.span
                                  .class("wb-water-badge", `is-${activeCountry.tapWater}`)
                                  .children(WATER_LABELS[activeCountry.tapWater]),
                                ` — ${activeCountry.tapWaterNote}`,
                              ),
                            ),
                          h.div
                            .class("wb-country-fact")
                            .children(h.dt("Tipping"), h.dd(activeCountry.tipping)),
                          h.div
                            .class("wb-country-fact")
                            .children(
                              h.dt("Driving side"),
                              h.dd(
                                activeCountry.drivingSide === "left" ? "Left side" : "Right side",
                              ),
                            ),
                          h.div
                            .class("wb-country-fact")
                            .children(h.dt("Transit"), h.dd(activeCountry.transitNote)),
                        ),
                      h.div.class("wb-country-phrases").children(
                        h.span.class("wb-guide-label").children("Essential phrases"),
                        h.ul.class("wb-phrase-list").children(
                          activeCountry.phrases.map((phrase, idx) =>
                            h.li
                              .key(`ph:${activeCountry.code}:${idx}`)
                              .class("wb-phrase-row")
                              .children(
                                h.span.class("wb-phrase-meaning").children(phrase.meaning),
                                h.div
                                  .class("wb-phrase-local-wrap")
                                  .children(
                                    h.span.class("wb-phrase-local").children(phrase.local),
                                    phrase.phonetic
                                      ? h.span.class("wb-phrase-phonetic").children(phrase.phonetic)
                                      : null,
                                  ),
                              ),
                          ),
                        ),
                      ),
                    ),
              )
            : h.div.class("wb-guide-card-tab").children(
                h.p
                  .class("wb-bundle-hint")
                  .children(
                    "Save a dietary, allergy, or medical note on this trip so you can show it full-screen offline.",
                  ),
                h.div
                  .class("wb-guide-presets")
                  .children(
                    h.span.class("wb-guide-label").children("Quick presets"),
                    h.div
                      .class("wb-guide-chip-row")
                      .children(
                        FIELD_CARD_PRESETS.map((preset) =>
                          h.button
                            .key(`preset:${preset.id}`)
                            .attr("type", "button")
                            .class("wb-guide-chip")
                            .on("click", props.onApplyPreset(preset.id))
                            .children(preset.label),
                        ),
                      ),
                  ),
                h.label.class("wb-guide-field").children(
                  h.span("Category"),
                  h.select
                    .class("wb-guide-input")
                    .value(props.draftCategory)
                    .on("change", ({ value }) => props.onChangeCategory(value as FieldCardCategory))
                    .children(
                      CATEGORY_OPTIONS.map((opt) =>
                        h.option.key(opt.value).attr("value", opt.value).children(opt.label),
                      ),
                    ),
                ),
                h.label.class("wb-guide-field").children(
                  h.span("Headline"),
                  h.input
                    .attr("type", "text")
                    .class("wb-guide-input")
                    .attr("placeholder", "e.g. Severe peanut allergy")
                    .value(props.draftHeadline)
                    .on("input", ({ value }) => props.onChangeHeadline(value)),
                ),
                h.label.class("wb-guide-field").children(
                  h.span("Details (optional)"),
                  h.textarea
                    .attr("rows", "3")
                    .class("wb-guide-input wb-guide-textarea")
                    .attr("placeholder", "What staff, waiters, or pharmacists should know…")
                    .value(props.draftDetail)
                    .on("input", ({ value }) => props.onChangeDetail(value)),
                ),
                props.savedMessage !== ""
                  ? h.p.class("wb-bundle-hint").attr("role", "status").children(props.savedMessage)
                  : null,
                h.div.class("wb-guide-card-actions").children(
                  h.button
                    .attr("type", "button")
                    .class("wb-btn wb-btn--primary")
                    .disabled(props.busy || !hasDraftHeadline)
                    .on("click", props.onSaveCard)
                    .children("Save card"),
                  h.button
                    .attr("type", "button")
                    .class("wb-btn")
                    .disabled(!hasDraftHeadline && !hasSavedCard)
                    .on("click", props.onShowFullscreenCard)
                    .children("Show full-screen card"),
                  hasSavedCard
                    ? h.button
                        .attr("type", "button")
                        .class("wb-btn wb-sync-disable")
                        .disabled(props.busy)
                        .on("click", props.onClearCard)
                        .children("Clear card")
                    : null,
                ),
              ),
        ),
        h.footer
          .class("wb-bundle-overlay__foot")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-btn")
              .on("click", props.onClose)
              .children("Done"),
          ),
      ),
    );
}

// High-contrast full-screen waiter/pharmacist-readable Dietary/Allergy/Medical card.
export function renderFieldCardFullscreenOverlay<Msg, Props>(
  h: BundleABuilder<Msg, Props>,
  display: FieldCardDisplay,
  messages: {
    onClose: Msg;
    onCopy: (text: string) => Msg;
  },
) {
  return h.div
    .class("wb-fieldcard-fullscreen")
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": `${display.badge}: ${display.headline}`,
      "data-wb-field-card-fullscreen": "",
    })
    .on("keydown", ({ key }) => (key === "Escape" ? messages.onClose : undefined))
    .children(
      h.header
        .class("wb-fieldcard-fullscreen__head")
        .children(
          h.span.class("wb-fieldcard-badge").children(display.badge),
          h.button
            .attr("type", "button")
            .class("wb-fieldcard-close")
            .on("click", messages.onClose)
            .children("Close"),
        ),
      h.div.class("wb-fieldcard-fullscreen__body").children(
        h.h2.class("wb-fieldcard-headline").children(display.headline),
        display.detail ? h.p.class("wb-fieldcard-detail").children(display.detail) : null,
        display.metaLines.length > 0
          ? h.div
              .class("wb-fieldcard-meta")
              .children(display.metaLines.map((line, idx) => h.p.key(`meta:${idx}`).children(line)))
          : null,
        display.countryLines.length > 0
          ? h.div.class("wb-fieldcard-countries").children(
              display.countryLines.map((line) =>
                h.div
                  .key(`fcl:${line.code}`)
                  .class("wb-fieldcard-country-row")
                  .children(
                    h.strong
                      .class("wb-fieldcard-country-head")
                      .children(
                        `${line.code} · ${line.name} — `,
                        h.span
                          .class("wb-fieldcard-num")
                          .children(
                            line.emergencyUnified
                              ? `${line.emergencyUnified} / ${line.ambulance}`
                              : line.ambulance,
                          ),
                      ),
                    h.span.class("wb-fieldcard-phrase").children(line.helpPhrase),
                    line.helpPhonetic
                      ? h.span.class("wb-fieldcard-phonetic").children(line.helpPhonetic)
                      : null,
                  ),
              ),
            )
          : null,
      ),
      h.footer
        .class("wb-fieldcard-fullscreen__foot")
        .children(
          h.button
            .attr("type", "button")
            .class("wb-fieldcard-btn wb-fieldcard-btn--secondary")
            .on("click", messages.onCopy(display.plainText))
            .children("Copy text"),
          h.button
            .attr("type", "button")
            .class("wb-fieldcard-btn wb-fieldcard-btn--primary")
            .on("click", messages.onClose)
            .children("Done"),
        ),
    );
}
