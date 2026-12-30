import type { ProjectedLeg, ProjectedPin } from "../geo.ts";
import { amazonStyleUrlForFinish, type MapProvider } from "../location.ts";
import { legColor, legDash } from "../mapsLinks.ts";
import {
  DARK_STYLE_URL,
  DETOUR_COLOR_DARK,
  DETOUR_COLOR_LIGHT,
  DRIVE_COLOR_DARK,
  GHOST_DASH_ARRAY,
  GHOST_OPACITY,
  LABEL_HALO_DARK,
  LABEL_HALO_LIGHT,
  LABEL_TEXT_DARK,
  LABEL_TEXT_LIGHT,
  LIGHT_STYLE_URL,
  OUT_OF_SCOPE_OPACITY,
  ROUTE_CASING_DARK,
  ROUTE_CASING_LIGHT,
  ROUTE_GHOST_COLOR,
  TILE_ERROR_THRESHOLD,
  type LegVisualStyle,
  type StreetThemePalette,
  type TileErrorOutcome,
  type TileHealthState,
} from "./types.ts";

export const INITIAL_TILE_HEALTH: TileHealthState = {
  errors: 0,
  reported: false,
};

export function tileFailed(
  state: TileHealthState,
  threshold: number = TILE_ERROR_THRESHOLD,
): TileErrorOutcome {
  const errors = state.errors + 1;
  const offline = !state.reported && errors >= threshold;
  return {
    state: { errors, reported: state.reported || offline },
    offline,
  };
}

export function tileLoaded(): TileHealthState {
  return INITIAL_TILE_HEALTH;
}

export function pinOpacity(pin: Pick<ProjectedPin, "role" | "inScope">): number {
  if (!pin.inScope) {
    return OUT_OF_SCOPE_OPACITY;
  }
  if (pin.role === "option-inactive") {
    return GHOST_OPACITY;
  }
  return 1;
}

export function legVisualStyle(
  leg: Pick<ProjectedLeg, "mode" | "ghost" | "inScope">,
  finish: "light" | "dark" = "light",
): LegVisualStyle {
  const opacity = !leg.inScope ? OUT_OF_SCOPE_OPACITY : leg.ghost ? GHOST_OPACITY : 0.92;
  const scopeClass = leg.inScope ? "is-in-scope" : "is-out-of-scope";
  const ghostClass = leg.ghost ? "is-ghost" : "";

  if (leg.ghost) {
    return {
      mode: leg.mode,
      ghost: true,
      inScope: leg.inScope,
      color: ROUTE_GHOST_COLOR,
      dashArray: GHOST_DASH_ARRAY,
      weight: 2,
      opacity,
      curved: leg.mode === "flight",
      showCasing: false,
      className: `street-leg street-leg--${leg.mode} ${ghostClass} ${scopeClass}`,
    };
  }

  const dashArray = legDash(leg.mode) ?? null;
  let weight = 2.6;
  let curved = false;
  let showCasing = leg.inScope;

  switch (leg.mode) {
    case "walk": {
      weight = 2.4;
      break;
    }
    case "cycle": {
      weight = 2.6;
      break;
    }
    case "train": {
      weight = 2.8;
      break;
    }
    case "drive": {
      weight = 2.8;
      break;
    }
    case "bus": {
      weight = 2.6;
      break;
    }
    case "ferry": {
      weight = 2.6;
      break;
    }
    case "flight": {
      weight = 2.4;
      curved = true;
      showCasing = false;
      break;
    }
    case "other": {
      weight = 2.4;
      break;
    }
  }

  return {
    mode: leg.mode,
    ghost: false,
    inScope: leg.inScope,
    color: finish === "dark" && leg.mode === "drive" ? DRIVE_COLOR_DARK : legColor(leg.mode),
    dashArray,
    weight,
    opacity,
    curved,
    showCasing,
    className: `street-leg street-leg--${leg.mode} ${scopeClass}`,
  };
}

export function dashArrayForLayer(dash: string, weight: number): number[] {
  const values = dash
    .trim()
    .split(/\s+/)
    .map((part) => Number(part))
    .filter((value) => Number.isFinite(value) && value > 0);
  if (values.length === 0) {
    return [2, 2];
  }
  const scale = weight > 0 ? weight : 1;
  return values.map((value) => Math.max(0.05, value / scale));
}

export function styleUrlForFinish(
  finish: "light" | "dark",
  provider: MapProvider = "openfreemap",
): string {
  if (provider === "amazon-location") {
    return amazonStyleUrlForFinish(finish);
  }
  return finish === "dark" ? DARK_STYLE_URL : LIGHT_STYLE_URL;
}

export function currentFinish(doc: Document): "light" | "dark" {
  return doc.documentElement.dataset.finish === "dark" ? "dark" : "light";
}

export function themePaletteForFinish(finish: "light" | "dark"): StreetThemePalette {
  if (finish === "dark") {
    return {
      casingColor: ROUTE_CASING_DARK,
      labelHaloColor: LABEL_HALO_DARK,
      labelTextColor: LABEL_TEXT_DARK,
      detourColor: DETOUR_COLOR_DARK,
    };
  }
  return {
    casingColor: ROUTE_CASING_LIGHT,
    labelHaloColor: LABEL_HALO_LIGHT,
    labelTextColor: LABEL_TEXT_LIGHT,
    detourColor: DETOUR_COLOR_LIGHT,
  };
}
