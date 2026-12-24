import type { MobileBuilder } from "./MobileChrome.ts";
import type { MobileMapCard } from "./types.ts";

export interface MobileMapCarouselProps<Msg> {
  cards: readonly MobileMapCard[];
  activeCardId: string;
  onSelectCard: (card: MobileMapCard) => Msg;
  onOpenCard: (card: MobileMapCard) => Msg;
}

export function renderMobileMapCarousel<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileMapCarouselProps<Msg>,
) {
  if (props.cards.length === 0) {
    return null;
  }

  return h.section
    .class("wb-m-carousel wb-mobile-only")
    .attr("aria-label", "Mapped stops")
    .children(
      h.div.class("wb-m-carousel__track").children(
        props.cards.map((card) => {
          const active = card.id === props.activeCardId;
          const actionLabel = card.kind === "cluster" ? "Open day" : "Details";
          return h.article
            .key(`m-card:${card.id}`)
            .class("wb-m-carousel__card", active && "is-active")
            .attr("data-card-id", card.id)
            .children(
              h.button
                .attr("type", "button")
                .class("wb-m-carousel__body")
                .attr("aria-pressed", active ? "true" : "false")
                .on("click", props.onSelectCard(card))
                .children(
                  h.span
                    .class("wb-m-carousel__head")
                    .children(
                      h.span
                        .class("wb-m-carousel__dot")
                        .attr("style", `background: ${card.color}`)
                        .attr("aria-hidden", "true"),
                      h.strong.class("wb-m-carousel__title").children(card.title),
                      card.badge !== "" && card.kind === "stop"
                        ? h.span.class("wb-m-carousel__badge").children(card.badge)
                        : null,
                    ),
                  h.span.class("wb-m-carousel__subtitle").children(card.subtitle),
                ),
              h.button
                .attr("type", "button")
                .class("wb-m-carousel__action")
                .on("click", props.onOpenCard(card))
                .children(actionLabel),
            );
        }),
      ),
      props.cards.length > 1
        ? h.div
            .class("wb-m-carousel__dots")
            .attr("aria-hidden", "true")
            .children(
              props.cards
                .slice(0, 12)
                .map((card) =>
                  h.span
                    .key(`m-dot:${card.id}`)
                    .class(
                      "wb-m-carousel__pager-dot",
                      card.id === props.activeCardId && "is-active",
                    ),
                ),
            )
        : null,
    );
}
