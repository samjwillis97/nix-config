import type { Day, Entry, FxRate, Id, Kind, Place, Trip } from "./types.ts";

const SOURCE =
  "https://www.intrepidtravel.com/au/serbia/express-orient-paris-istanbul-174326";
const CURRENCY = "EUR";
const TRIP_TITLE = "Paris → Istanbul";
const TRIP_WINDOW = "Flexible dates · 15-day tour";
const UNCOMMON_PARIS_WALK_MINOR = 5500;
const WELCOME_MEETING_TIME = "18:00";
const SHORT_DURATION_MIN = 60;
const WALK_DURATION_MIN = 90;
const FULL_VISIT_DURATION_MIN = 150;
const LONG_VISIT_DURATION_MIN = 120;
const UNCOMMON_PARIS_WALK_DURATION_MIN = 120;
const BRIEF_VISIT_DURATION_MIN = 45;
const SUNSET_VISIT_DURATION_MIN = 75;

// Fixed rates are pinned at booking time; dynamic currencies resolve from trip.fxRates.
const FX_UPDATED_AT = "2026-05-01T00:00:00Z";
const HUF_FX_RATE = 0.0025;
const RSD_FX_RATE = 0.0085;
const TRY_FX_RATE = 0.027;
const AUD_FX_RATE = 0.6;
const HUF_FIXED_RATE = 0.0024;
const RSD_FIXED_RATE = 0.0085;
const TRY_FIXED_RATE = 0.026;
const AUD_FIXED_RATE = 0.6;

interface DaySpec {
  key: string;
  title: string;
  note?: string;
}

type EntryFields = Partial<
  Pick<
    Entry,
    | "note"
    | "parentId"
    | "placeId"
    | "toPlaceId"
    | "mode"
    | "date"
    | "time"
    | "zone"
    | "endDate"
    | "endTime"
    | "endZone"
    | "number"
    | "booked"
    | "done"
    | "isIdea"
    | "costMinor"
    | "costCurrency"
    | "fxRateFixed"
    | "source"
    | "activeOptionId"
    | "durationMin"
    | "softTime"
  >
>;

const daySpecs: DaySpec[] = [
  {
    key: "before",
    title: "Before · Sydney → Paris",
    note: "Optional flight day · book separately; flights are not included in the tour.",
  },
  { key: "d1", title: "Day 1 · Paris" },
  { key: "d2", title: "Day 2 · Strasbourg" },
  { key: "d3", title: "Day 3 · Munich" },
  { key: "d4", title: "Day 4 · Munich" },
  { key: "d5", title: "Day 5 · Salzburg / Vienna" },
  { key: "d6", title: "Day 6 · Vienna" },
  { key: "d7", title: "Day 7 · Budapest" },
  { key: "d8", title: "Day 8 · Budapest" },
  { key: "d9", title: "Day 9 · Novi Sad / Belgrade" },
  { key: "d10", title: "Day 10 · Belgrade" },
  { key: "d11", title: "Day 11 · Niš" },
  { key: "d12", title: "Day 12 · Sofia / Plovdiv" },
  { key: "d13", title: "Day 13 · Plovdiv / Overnight train" },
  { key: "d14", title: "Day 14 · Istanbul" },
  { key: "d15", title: "Day 15 · Istanbul" },
  {
    key: "after",
    title: "After · Istanbul → Sydney",
    note: "Optional flight day · book separately; flights are not included in the tour.",
  },
];

// Builds an entry while leaving absent optional fields out of the object entirely.
function makeEntry(
  id: Id,
  dayId: Id | undefined,
  kind: Kind,
  title: string,
  fields: EntryFields,
): Entry {
  const entry: Entry = { id, kind, title };
  if (dayId !== undefined) {
    entry.dayId = dayId;
  }
  for (const key of Object.keys(fields) as Array<keyof EntryFields>) {
    const value = fields[key];
    if (value !== undefined) {
      Object.assign(entry, { [key]: value });
    }
  }
  return entry;
}

function manualRate(rate: number): FxRate {
  return { rate, source: "manual", updatedAt: FX_UPDATED_AT };
}

// Creates a fresh, editable copy of the Intrepid Paris–Istanbul sample trip.
export function exampleTrip(): Trip {
  const id = (): Id => crypto.randomUUID();

  const places: Place[] = [
    // Base cities keep the exact coordinates asserted by example tests.
    { id: id(), name: "Sydney", lat: -33.87, lon: 151.21 },
    { id: id(), name: "Paris", lat: 48.86, lon: 2.35 },
    { id: id(), name: "Strasbourg", lat: 48.58, lon: 7.75 },
    { id: id(), name: "Munich", lat: 48.14, lon: 11.58 },
    { id: id(), name: "Salzburg", lat: 47.8, lon: 13.05 },
    { id: id(), name: "Vienna", lat: 48.21, lon: 16.37 },
    { id: id(), name: "Budapest", lat: 47.5, lon: 19.04 },
    { id: id(), name: "Novi Sad", lat: 45.25, lon: 19.84 },
    { id: id(), name: "Belgrade", lat: 44.81, lon: 20.46 },
    { id: id(), name: "Niš", lat: 43.32, lon: 21.9 },
    { id: id(), name: "Sofia", lat: 42.7, lon: 23.32 },
    { id: id(), name: "Plovdiv", lat: 42.14, lon: 24.75 },
    { id: id(), name: "Istanbul", lat: 41.01, lon: 28.98 },

    // Paris.
    { id: id(), name: "Hotel Paris Lafayette", lat: 48.8733, lon: 2.3542 },
    { id: id(), name: "Hôtel du Nord", lat: 48.8729, lon: 2.3652 },
    { id: id(), name: "Gare de l'Est", lat: 48.8763, lon: 2.359 },
    { id: id(), name: "Louvre Museum", lat: 48.8606, lon: 2.3376 },
    {
      id: id(),
      name: "Café Kitsuné Palais Royal",
      lat: 48.8635,
      lon: 2.3369,
    },
    {
      id: id(),
      name: "Shakespeare and Company",
      lat: 48.8526,
      lon: 2.3471,
    },
    { id: id(), name: "Sainte-Chapelle", lat: 48.8555, lon: 2.345 },
    { id: id(), name: "Eiffel Tower", lat: 48.8584, lon: 2.2945 },
    {
      id: id(),
      name: "Marché des Enfants Rouges",
      lat: 48.8633,
      lon: 2.3624,
    },
    { id: id(), name: "Bouillon Chartier", lat: 48.8719, lon: 2.343 },
    { id: id(), name: "Musée d'Orsay", lat: 48.86, lon: 2.3266 },
    { id: id(), name: "Café de Flore", lat: 48.854, lon: 2.3325 },
    { id: id(), name: "Sacré-Cœur", lat: 48.8867, lon: 2.3431 },

    // Strasbourg.
    {
      id: id(),
      name: "Strasbourg Cathedral",
      lat: 48.5819,
      lon: 7.751,
    },
    { id: id(), name: "La Petite France", lat: 48.5802, lon: 7.7375 },
    { id: id(), name: "Gare de Strasbourg", lat: 48.5851, lon: 7.7345 },
    { id: id(), name: "Maison Kammerzell", lat: 48.5815, lon: 7.7499 },
    { id: id(), name: "Palais Rohan", lat: 48.5812, lon: 7.7531 },
    { id: id(), name: "Hôtel Les Haras", lat: 48.5808, lon: 7.742 },

    // Munich.
    {
      id: id(),
      name: "Marienplatz Glockenspiel",
      lat: 48.1374,
      lon: 11.5755,
    },
    { id: id(), name: "Viktualienmarkt", lat: 48.1352, lon: 11.5764 },
    { id: id(), name: "Munich Residence", lat: 48.1415, lon: 11.578 },
    { id: id(), name: "Deutsches Museum", lat: 48.13, lon: 11.5835 },
    { id: id(), name: "Hofbräuhaus", lat: 48.1376, lon: 11.5799 },
    { id: id(), name: "Café Glockenspiel", lat: 48.1365, lon: 11.5746 },
    { id: id(), name: "München Hauptbahnhof", lat: 48.1402, lon: 11.5585 },
    {
      id: id(),
      name: "Englischer Garten Chinesischer Turm",
      lat: 48.1544,
      lon: 11.585,
    },
    { id: id(), name: "Hotel Königshof", lat: 48.1398, lon: 11.562 },
    { id: id(), name: "Café Tambosi", lat: 48.1433, lon: 11.581 },
    { id: id(), name: "Isar River", lat: 48.13, lon: 11.59 },

    // Salzburg.
    {
      id: id(),
      name: "Salzburg Hauptbahnhof",
      lat: 47.813,
      lon: 13.0455,
    },
    {
      id: id(),
      name: "Hohensalzburg Fortress",
      lat: 47.795,
      lon: 13.0476,
    },
    { id: id(), name: "Getreidegasse", lat: 47.8001, lon: 13.043 },
    { id: id(), name: "Café Tomaselli", lat: 47.8003, lon: 13.0425 },

    // Vienna.
    { id: id(), name: "Wien Hauptbahnhof", lat: 48.185, lon: 16.376 },
    {
      id: id(),
      name: "St. Stephen's Cathedral",
      lat: 48.2085,
      lon: 16.3728,
    },
    { id: id(), name: "Graben", lat: 48.2089, lon: 16.3695 },
    { id: id(), name: "Vollpension Café", lat: 48.1949, lon: 16.3575 },
    { id: id(), name: "Schönbrunn Palace", lat: 48.1845, lon: 16.3122 },
    { id: id(), name: "Albertina Museum", lat: 48.2042, lon: 16.3681 },
    { id: id(), name: "Vienna State Opera", lat: 48.203, lon: 16.369 },
    { id: id(), name: "Naschmarkt", lat: 48.1986, lon: 16.3634 },
    { id: id(), name: "Café Central", lat: 48.2104, lon: 16.3655 },
    { id: id(), name: "Hotel Sacher Vienna", lat: 48.2039, lon: 16.3693 },
    {
      id: id(),
      name: "Kunsthistorisches Museum",
      lat: 48.2038,
      lon: 16.362,
    },
    { id: id(), name: "Donaukanal", lat: 48.22, lon: 16.365 },

    // Budapest.
    {
      id: id(),
      name: "Budapest Keleti Station",
      lat: 47.5004,
      lon: 19.0838,
    },
    { id: id(), name: "Chain Bridge", lat: 47.4983, lon: 19.0437 },
    { id: id(), name: "Hotel Gellért", lat: 47.4837, lon: 19.052 },
    { id: id(), name: "Great Market Hall", lat: 47.4868, lon: 19.0583 },
    { id: id(), name: "Fisherman's Bastion", lat: 47.5022, lon: 19.0347 },
    { id: id(), name: "Szimpla Kert", lat: 47.4971, lon: 19.0635 },
    { id: id(), name: "Buda Castle", lat: 47.4962, lon: 19.0396 },
    {
      id: id(),
      name: "Széchenyi Thermal Bath",
      lat: 47.5186,
      lon: 19.077,
    },
    {
      id: id(),
      name: "Hungarian Parliament",
      lat: 47.5071,
      lon: 19.0456,
    },
    { id: id(), name: "New York Café", lat: 47.4986, lon: 19.0707 },
    { id: id(), name: "Citadella", lat: 47.4829, lon: 19.0465 },
    { id: id(), name: "Rudas Baths", lat: 47.489, lon: 19.0475 },
    { id: id(), name: "Instant-Fogas", lat: 47.497, lon: 19.071 },

    // Novi Sad.
    { id: id(), name: "Novi Sad City Hall", lat: 45.255, lon: 19.8425 },
    {
      id: id(),
      name: "Petrovaradin Fortress",
      lat: 45.2517,
      lon: 19.8634,
    },
    { id: id(), name: "Dunavski Park", lat: 45.2565, lon: 19.848 },

    // Belgrade.
    {
      id: id(),
      name: "Hotel Moscow Belgrade",
      lat: 44.8125,
      lon: 20.4612,
    },
    { id: id(), name: "Kalemegdan Park", lat: 44.822, lon: 20.45 },
    { id: id(), name: "Belgrade Fortress", lat: 44.8234, lon: 20.4503 },
    { id: id(), name: "St Sava Church", lat: 44.798, lon: 20.469 },
    {
      id: id(),
      name: "Nikola Tesla Museum",
      lat: 44.8052,
      lon: 20.4705,
    },
    { id: id(), name: "Skadarlija", lat: 44.8176, lon: 20.4643 },
    { id: id(), name: "Dorćol Platz", lat: 44.8246, lon: 20.4595 },
    { id: id(), name: "Ada Ciganlija", lat: 44.789, lon: 20.425 },
    { id: id(), name: "Zemun", lat: 44.845, lon: 20.41 },
    {
      id: id(),
      name: "Museum of Contemporary Art Belgrade",
      lat: 44.812,
      lon: 20.441,
    },

    // Niš.
    { id: id(), name: "Niš Fortress", lat: 43.3255, lon: 21.896 },
    {
      id: id(),
      name: "Mediana Archaeological Site",
      lat: 43.3103,
      lon: 21.9255,
    },
    { id: id(), name: "Tinkers Alley", lat: 43.3215, lon: 21.8958 },
    { id: id(), name: "Hotel Ambasador Niš", lat: 43.3215, lon: 21.899 },

    // Sofia.
    {
      id: id(),
      name: "Alexander Nevsky Cathedral",
      lat: 42.6957,
      lon: 23.332,
    },
    { id: id(), name: "Vitosha Boulevard", lat: 42.6925, lon: 23.3205 },
    {
      id: id(),
      name: "Central Market Hall Sofia",
      lat: 42.7005,
      lon: 23.3225,
    },
    {
      id: id(),
      name: "Sofia Central Railway Station",
      lat: 42.7123,
      lon: 23.321,
    },
    {
      id: id(),
      name: "National Palace of Culture",
      lat: 42.685,
      lon: 23.3195,
    },

    // Plovdiv.
    { id: id(), name: "Roman Theatre Plovdiv", lat: 42.1471, lon: 24.7513 },
    { id: id(), name: "Nebet Tepe", lat: 42.1489, lon: 24.7477 },
    { id: id(), name: "Kapana District", lat: 42.1467, lon: 24.7526 },
    {
      id: id(),
      name: "Plovdiv Central Railway Station",
      lat: 42.135,
      lon: 24.741,
    },
    {
      id: id(),
      name: "Ancient Stadium of Philippopolis",
      lat: 42.1466,
      lon: 24.7485,
    },
    { id: id(), name: "Hotel Dafi Plovdiv", lat: 42.1455, lon: 24.748 },

    // Istanbul.
    { id: id(), name: "Blue Mosque", lat: 41.0054, lon: 28.9768 },
    { id: id(), name: "Hagia Sophia", lat: 41.0086, lon: 28.9802 },
    { id: id(), name: "Hippodrome", lat: 41.0062, lon: 28.975 },
    { id: id(), name: "Grand Bazaar", lat: 41.0108, lon: 28.968 },
    { id: id(), name: "Spice Bazaar", lat: 41.0165, lon: 28.9706 },
    { id: id(), name: "Eminönü Ferry Pier", lat: 41.0175, lon: 28.9725 },
    { id: id(), name: "Karaköy Ferry Pier", lat: 41.0228, lon: 28.977 },
    { id: id(), name: "Galata Tower", lat: 41.0256, lon: 28.9741 },
    { id: id(), name: "Taksim Square", lat: 41.037, lon: 28.985 },
    { id: id(), name: "Hotel Ibrahim Pasha", lat: 41.0056, lon: 28.973 },
    { id: id(), name: "Kadıköy Market", lat: 40.9909, lon: 29.0303 },
    { id: id(), name: "Ortaköy Mosque", lat: 41.0473, lon: 29.027 },
    { id: id(), name: "Topkapi Palace", lat: 41.0115, lon: 28.9833 },
    {
      id: id(),
      name: "Kılıç Ali Paşa Hamamı",
      lat: 41.0237,
      lon: 28.982,
    },
    { id: id(), name: "Moda Çay Bahçesi", lat: 40.984, lon: 29.025 },
  ];

  const place = (name: string): Id => {
    const found = places.find((candidate) => candidate.name === name);
    if (!found) {
      throw new Error(`Unknown example place: ${name}`);
    }
    return found.id;
  };

  const days: Day[] = daySpecs.map((spec) => {
    const day: Day = { id: id(), title: spec.title };
    if (spec.note !== undefined) {
      day.note = spec.note;
    }
    return day;
  });

  const dayIds = new Map<string, Id>();
  daySpecs.forEach((spec, index) => {
    dayIds.set(spec.key, days[index].id);
  });

  const dayId = (key: string): Id => {
    const found = dayIds.get(key);
    if (!found) {
      throw new Error(`Unknown example day: ${key}`);
    }
    return found;
  };

  const entries: Entry[] = [];

  const add = (
    dayKey: string | undefined,
    kind: Kind,
    title: string,
    fields: EntryFields = {},
  ): Entry => {
    const entry = makeEntry(
      id(),
      dayKey === undefined ? undefined : dayId(dayKey),
      kind,
      title,
      fields,
    );
    entries.push(entry);
    return entry;
  };

  // Optional flights bracket the tour on their own undated travel days.
  add("before", "leg", "Fly to Paris", {
    placeId: place("Sydney"),
    toPlaceId: place("Paris"),
    mode: "flight",
    costMinor: 185000,
    costCurrency: "AUD",
    fxRateFixed: AUD_FIXED_RATE,
    booked: true,
    note: "Sydney → Paris. Book separately. From CDG, RER B to Gare du Nord takes about 30–35 minutes, plus onward transfer to the hotel.",
  });

  // Day 1 in Paris: hotels, landmarks, walking link and clustered café ideas.
  add("d1", "visit", "Welcome meeting", {
    placeId: place("Hotel Paris Lafayette"),
    time: WELCOME_MEETING_TIME,
    durationMin: SHORT_DURATION_MIN,
    note: "Hotel Paris Lafayette · 23 rue des Messageries, 75010 Paris. Bring insurance and emergency contact details.",
  });
  add("d1", "meal", "Optional group dinner", {
    placeId: place("Bouillon Chartier"),
    costMinor: 3200,
    costCurrency: CURRENCY,
    note: "Choose a restaurant with the group. Dinner is extra; Bouillon Chartier is a classic budget option.",
  });
  const parisHotelGroup = add("d1", "group", "Compare options · Paris hotels", {
    note: "Compare the tour hotel against a Canal Saint-Martin alternative before booking.",
  });
  const parisHotelA = add("d1", "stay", "Hotel Paris Lafayette", {
    parentId: parisHotelGroup.id,
    placeId: place("Hotel Paris Lafayette"),
    costMinor: 18500,
    costCurrency: CURRENCY,
    booked: true,
    note: "23 rue des Messageries, 75010 Paris · tour hotel for Day 1.",
  });
  add("d1", "stay", "Hôtel du Nord", {
    parentId: parisHotelGroup.id,
    placeId: place("Hôtel du Nord"),
    costMinor: 22400,
    costCurrency: CURRENCY,
    note: "Canal Saint-Martin alternative · 102 quai de Jemmapes.",
  });
  parisHotelGroup.activeOptionId = parisHotelA.id;
  add("d1", "visit", "Louvre highlights", {
    placeId: place("Louvre Museum"),
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 2200,
    costCurrency: CURRENCY,
    booked: true,
    note: "Timed entry recommended; start with the Denon wing.",
  });
  add("d1", "leg", "Walk to Palais Royal", {
    placeId: place("Hotel Paris Lafayette"),
    toPlaceId: place("Café Kitsuné Palais Royal"),
    mode: "walk",
    note: "10-minute walk south through the covered passages and Palais Royal arcades.",
  });
  add("d1", "meal", "Café Kitsuné matcha stop", {
    placeId: place("Café Kitsuné Palais Royal"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 1400,
    costCurrency: CURRENCY,
    note: "Optional café stop in the Palais Royal arcades.",
  });
  add("d1", "visit", "Shakespeare and Company browsing", {
    placeId: place("Shakespeare and Company"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    note: "Optional bookshop browse facing Notre-Dame.",
  });
  add("d1", "visit", "Sainte-Chapelle stained glass", {
    placeId: place("Sainte-Chapelle"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 1300,
    costCurrency: CURRENCY,
    note: "Optional rainy-day visit; book a timed slot.",
  });
  add("d1", "visit", "Eiffel Tower sunset", {
    placeId: place("Eiffel Tower"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    note: "Optional evening walk to the Champ de Mars.",
  });
  add("d1", "meal", "Marché des Enfants Rouges lunch", {
    placeId: place("Marché des Enfants Rouges"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 1800,
    costCurrency: CURRENCY,
    note: "Optional market lunch in the Marais.",
  });

  // Day 2 in Strasbourg.
  add("d2", "leg", "High-speed train", {
    placeId: place("Gare de l'Est"),
    toPlaceId: place("Gare de Strasbourg"),
    mode: "train",
    note: "Paris → Strasbourg.",
  });
  const oldTownWalk = add("d2", "visit", "Old town walk", {
    placeId: place("Strasbourg Cathedral"),
    durationMin: WALK_DURATION_MIN,
    note: "Explore with the leader and try tarte flambée (included).",
  });
  add("d2", "meal", "Tarte flambée tasting", {
    parentId: oldTownWalk.id,
    placeId: place("Maison Kammerzell"),
    note: "Included · try it with the leader during the old town walk.",
  });
  add("d2", "visit", "Palais Rohan museums", {
    placeId: place("Palais Rohan"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 1200,
    costCurrency: CURRENCY,
    note: "Optional museum stop beside the cathedral.",
  });
  add("d2", "note", "Free afternoon", {
    placeId: place("La Petite France"),
    note: "Walk the canals of La Petite France or visit the museums at Palais Rohan.",
  });
  add("d2", "leg", "Cycle along the Ill", {
    placeId: place("La Petite France"),
    toPlaceId: place("Hôtel Les Haras"),
    mode: "cycle",
    note: "Short riverside cycle back to the hotel.",
  });
  add("d2", "stay", "Hotel in Strasbourg", {
    placeId: place("Hôtel Les Haras"),
    costMinor: 16500,
    costCurrency: CURRENCY,
    booked: true,
    note: "Intrepid hotel stay in the Petite France quarter.",
  });

  // Day 3 in Munich.
  add("d3", "leg", "Morning train", {
    placeId: place("Gare de Strasbourg"),
    toPlaceId: place("München Hauptbahnhof"),
    mode: "train",
    note: "Strasbourg → Munich.",
  });
  add("d3", "visit", "Guided walk", {
    placeId: place("Marienplatz Glockenspiel"),
    durationMin: WALK_DURATION_MIN,
    note: "Get oriented in the city, then explore independently.",
  });
  add("d3", "meal", "Hofbräuhaus dinner", {
    placeId: place("Hofbräuhaus"),
    costMinor: 4200,
    costCurrency: CURRENCY,
    booked: true,
    note: "Bavarian dinner near Marienplatz; reserve a table for groups.",
  });
  add("d3", "stay", "Hotel in Munich", {
    placeId: place("Hotel Königshof"),
    costMinor: 21200,
    costCurrency: CURRENCY,
    booked: true,
    note: "Two nights, Days 3–4 · near Karlsplatz.",
  });

  // Day 4 in Munich.
  add("d4", "visit", "Deutsches Museum", {
    placeId: place("Deutsches Museum"),
    durationMin: FULL_VISIT_DURATION_MIN,
    costMinor: 1500,
    costCurrency: CURRENCY,
    note: "Science and transport museum on the Museum Island.",
  });
  add("d4", "visit", "Munich Residence treasury", {
    placeId: place("Munich Residence"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    costMinor: 900,
    costCurrency: CURRENCY,
    note: "Optional rainy-day palace and treasury visit.",
  });
  add("d4", "note", "Free day", {
    placeId: place("Viktualienmarkt"),
    note: "Consider the Glockenspiel at Marienplatz, the Residence or the Deutsches Museum.",
  });
  add("d4", "leg", "Cycle along the Isar", {
    placeId: place("Deutsches Museum"),
    toPlaceId: place("Englischer Garten Chinesischer Turm"),
    mode: "cycle",
    note: "Riverside cycle path into the English Garden.",
  });
  add("d4", "visit", "Chinesischer Turm beer garden", {
    placeId: place("Englischer Garten Chinesischer Turm"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    costMinor: 2800,
    costCurrency: CURRENCY,
    note: "Optional beer garden stop under the chestnut trees.",
  });
  add("d4", "meal", "Café Glockenspiel breakfast", {
    placeId: place("Café Glockenspiel"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 1650,
    costCurrency: CURRENCY,
    note: "Optional breakfast overlooking Marienplatz.",
  });
  add("d4", "meal", "Viktualienmarkt snack", {
    placeId: place("Viktualienmarkt"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 1200,
    costCurrency: CURRENCY,
    note: "Optional market snack between sights.",
  });

  // Day 5 from Munich to Salzburg and on to Vienna.
  add("d5", "leg", "Train to Salzburg", {
    placeId: place("München Hauptbahnhof"),
    toPlaceId: place("Salzburg Hauptbahnhof"),
    mode: "train",
    note: "Munich → Salzburg. Leave Munich early; join the orientation walk.",
  });
  add("d5", "visit", "Salzburg orientation walk", {
    placeId: place("Getreidegasse"),
    durationMin: SHORT_DURATION_MIN,
    note: "Join the leader on arrival in Salzburg.",
  });
  add("d5", "visit", "Hohensalzburg Fortress", {
    placeId: place("Hohensalzburg Fortress"),
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 1600,
    costCurrency: CURRENCY,
    booked: true,
    note: "Funicular and fortress visit included.",
  });
  add("d5", "meal", "Café Tomaselli coffee", {
    placeId: place("Café Tomaselli"),
    costMinor: 1800,
    costCurrency: CURRENCY,
    note: "Historic coffee house on the Alter Markt.",
  });
  add("d5", "leg", "Train to Vienna", {
    placeId: place("Salzburg Hauptbahnhof"),
    toPlaceId: place("Wien Hauptbahnhof"),
    mode: "train",
    note: "Salzburg → Vienna. Continue after lunch; evening at leisure.",
  });
  add("d5", "stay", "Hotel in Vienna", {
    placeId: place("Hotel Sacher Vienna"),
    costMinor: 24800,
    costCurrency: CURRENCY,
    booked: true,
    note: "Two nights, Days 5–6 · behind the Staatsoper.",
  });

  // Day 6 in Vienna.
  add("d6", "visit", "Historic centre", {
    placeId: place("St. Stephen's Cathedral"),
    durationMin: WALK_DURATION_MIN,
    note: "Walk from St Stephen's Cathedral towards the Graben.",
  });
  add("d6", "meal", "Vollpension", {
    placeId: place("Vollpension Café"),
    costMinor: 2400,
    costCurrency: CURRENCY,
    note: "Coffee and cake included.",
  });
  add("d6", "visit", "Schönbrunn Palace", {
    placeId: place("Schönbrunn Palace"),
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 2200,
    costCurrency: CURRENCY,
    booked: true,
    note: "Imperial apartments and gardens; allow extra time for the tram.",
  });
  add("d6", "note", "Free afternoon", {
    placeId: place("Graben"),
    note: "Consider Schönbrunn Palace or the Albertina.",
  });
  add("d6", "visit", "Albertina rainy-day museum", {
    placeId: place("Albertina Museum"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    costMinor: 1900,
    costCurrency: CURRENCY,
    note: "Optional print collection and Habsburg state rooms.",
  });
  add("d6", "meal", "Naschmarkt lunch", {
    placeId: place("Naschmarkt"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 2100,
    costCurrency: CURRENCY,
    note: "Optional market stalls between the Secession and Karlsplatz.",
  });
  add("d6", "meal", "Café Central cake", {
    placeId: place("Café Central"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 1650,
    costCurrency: CURRENCY,
    note: "Optional coffee and Sachertorte.",
  });
  add("d6", "visit", "Vienna State Opera standing room", {
    placeId: place("Vienna State Opera"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 1400,
    costCurrency: CURRENCY,
    note: "Optional same-day standing tickets near the Stehplatz entrance.",
  });

  // Day 7 in Budapest.
  add("d7", "leg", "Train to Budapest", {
    placeId: place("Wien Hauptbahnhof"),
    toPlaceId: place("Budapest Keleti Station"),
    mode: "train",
    note: "Vienna → Budapest. Spend the morning in Vienna before travelling east.",
  });
  add("d7", "visit", "Orientation walk", {
    placeId: place("Chain Bridge"),
    durationMin: WALK_DURATION_MIN,
    note: "Free afternoon afterwards; consider a Danube cruise.",
  });
  add("d7", "meal", "Goulash lunch at Great Market Hall", {
    placeId: place("Great Market Hall"),
    costMinor: 890000,
    costCurrency: "HUF",
    booked: true,
    note: "Pay in forints; dynamic HUF rate applies from trip.fxRates.",
  });
  add("d7", "stay", "Hotel in Budapest", {
    placeId: place("Hotel Gellért"),
    costMinor: 17600,
    costCurrency: CURRENCY,
    booked: true,
    note: "Two nights, Days 7–8 · on the Danube at the foot of Gellért Hill.",
  });
  add("d7", "visit", "Fisherman's Bastion sunset", {
    placeId: place("Fisherman's Bastion"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Optional panoramic viewpoint over the Danube.",
  });
  add("d7", "meal", "Szimpla Kert ruin bar", {
    placeId: place("Szimpla Kert"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 550000,
    costCurrency: "HUF",
    fxRateFixed: HUF_FIXED_RATE,
    note: "Optional night spot in the old Jewish quarter; fixed HUF rate.",
  });

  // Day 8 in Budapest.
  add("d8", "visit", "Buda Castle", {
    placeId: place("Buda Castle"),
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 3000,
    costCurrency: CURRENCY,
    booked: true,
    note: "Castle visit and funicular included.",
  });
  add("d8", "visit", "Széchenyi Thermal Bath", {
    placeId: place("Széchenyi Thermal Bath"),
    durationMin: FULL_VISIT_DURATION_MIN,
    costMinor: 980000,
    costCurrency: "HUF",
    fxRateFixed: HUF_FIXED_RATE,
    booked: true,
    note: "Thermal bath soak; fixed HUF rate locked at booking.",
  });
  add("d8", "note", "Free afternoon", {
    placeId: place("Hungarian Parliament"),
    note: "Explore the city on foot, by bike or along the Danube.",
  });
  add("d8", "visit", "Hungarian Parliament riverside", {
    placeId: place("Hungarian Parliament"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 350000,
    costCurrency: "HUF",
    note: "Optional guided tour or riverside walk; dynamic HUF rate.",
  });
  add("d8", "meal", "New York Café", {
    placeId: place("New York Café"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 260000,
    costCurrency: "HUF",
    note: "Optional grand café stop; dynamic HUF rate.",
  });

  // Day 9 from Budapest through Novi Sad to Belgrade.
  add("d9", "leg", "Private transfer", {
    placeId: place("Budapest"),
    toPlaceId: place("Novi Sad"),
    mode: "bus",
    note: "Budapest → Novi Sad. Allow extra time at the border; waits can exceed an hour.",
  });
  const noviSad = add("d9", "visit", "Novi Sad", {
    placeId: place("Novi Sad City Hall"),
    durationMin: LONG_VISIT_DURATION_MIN,
    note: "Guided walk and included lunch.",
  });
  add("d9", "meal", "Included lunch", {
    parentId: noviSad.id,
    placeId: place("Novi Sad City Hall"),
    note: "Included with the guided walk in Novi Sad.",
  });
  add("d9", "visit", "Petrovaradin Fortress walk", {
    placeId: place("Petrovaradin Fortress"),
    durationMin: WALK_DURATION_MIN,
    note: "Cross the Danube for fortress views and the clock tower.",
  });
  add("d9", "meal", "Dunavski Park coffee", {
    placeId: place("Dunavski Park"),
    costMinor: 150000,
    costCurrency: "RSD",
    fxRateFixed: RSD_FIXED_RATE,
    note: "Fixed RSD rate for a quick park-side coffee.",
  });
  add("d9", "leg", "Continue to Belgrade", {
    placeId: place("Novi Sad"),
    toPlaceId: place("Belgrade"),
    mode: "bus",
    note: "Free evening in the capital.",
  });
  add("d9", "stay", "Hotel in Belgrade", {
    placeId: place("Hotel Moscow Belgrade"),
    costMinor: 15400,
    costCurrency: CURRENCY,
    booked: true,
    note: "Two nights, Days 9–10 · historic hotel on Terazije.",
  });

  // Day 10 in Belgrade.
  add("d10", "visit", "Kalemegdan Park", {
    placeId: place("Kalemegdan Park"),
    durationMin: WALK_DURATION_MIN,
    note: "Orientation walk and included fortress visit.",
  });
  add("d10", "visit", "Belgrade Fortress", {
    placeId: place("Belgrade Fortress"),
    durationMin: SHORT_DURATION_MIN,
    note: "Ramparts and river confluence viewpoint.",
  });
  add("d10", "meal", "Skadarlija dinner", {
    placeId: place("Skadarlija"),
    costMinor: 320000,
    costCurrency: "RSD",
    booked: true,
    note: "Traditional kafana dinner; dynamic RSD rate from trip.fxRates.",
  });
  add("d10", "note", "Free afternoon", {
    placeId: place("Belgrade"),
    note: "Consider St Sava Church or the Nikola Tesla Museum.",
  });
  add("d10", "visit", "St Sava Church", {
    placeId: place("St Sava Church"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Optional mosaic interiors and dome viewpoint.",
  });
  add("d10", "visit", "Nikola Tesla Museum", {
    placeId: place("Nikola Tesla Museum"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 80000,
    costCurrency: "RSD",
    note: "Optional guided demonstration; dynamic RSD rate.",
  });
  add("d10", "meal", "Dorćol Platz evening", {
    placeId: place("Dorćol Platz"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 180000,
    costCurrency: "RSD",
    note: "Optional craft beer and street food; dynamic RSD rate.",
  });

  // Day 11 in Niš.
  add("d11", "leg", "Early train", {
    placeId: place("Belgrade"),
    toPlaceId: place("Niš"),
    mode: "train",
    note: "Belgrade → Niš. Bring snacks for the journey.",
  });
  add("d11", "visit", "Orientation walk", {
    placeId: place("Niš Fortress"),
    durationMin: SHORT_DURATION_MIN,
    note: "Free time afterwards; consider Mediana.",
  });
  add("d11", "visit", "Mediana Archaeological Site", {
    placeId: place("Mediana Archaeological Site"),
    durationMin: WALK_DURATION_MIN,
    costMinor: 60000,
    costCurrency: "RSD",
    note: "Roman villa remains; dynamic RSD rate.",
  });
  add("d11", "meal", "Tinkers Alley lunch", {
    placeId: place("Tinkers Alley"),
    costMinor: 140000,
    costCurrency: "RSD",
    fxRateFixed: RSD_FIXED_RATE,
    note: "Fixed RSD rate for a traditional grill lunch.",
  });
  add("d11", "note", "Free time", {
    placeId: place("Niš"),
    note: "Walk the fortress walls or browse the old bazaar.",
  });
  add("d11", "stay", "Hotel in Niš", {
    placeId: place("Hotel Ambasador Niš"),
    costMinor: 9800,
    costCurrency: CURRENCY,
    booked: true,
    note: "Intrepid hotel stay · central Niš.",
  });

  // Day 12 from Niš via Sofia to Plovdiv.
  add("d12", "leg", "Private transfer", {
    placeId: place("Niš"),
    toPlaceId: place("Sofia"),
    mode: "bus",
    note: "Niš → Sofia.",
  });
  add("d12", "visit", "Explore Sofia", {
    placeId: place("Alexander Nevsky Cathedral"),
    durationMin: LONG_VISIT_DURATION_MIN,
    note: "Metro and tram orientation, then free time.",
  });
  add("d12", "visit", "Vitosha Boulevard stroll", {
    placeId: place("Vitosha Boulevard"),
    durationMin: SHORT_DURATION_MIN,
    note: "Pedestrian boulevard from the cathedral towards NDK.",
  });
  add("d12", "meal", "Central Market Hall Sofia lunch", {
    placeId: place("Central Market Hall Sofia"),
    costMinor: 1900,
    costCurrency: CURRENCY,
    note: "Local produce and lunch counters in the central market hall.",
  });
  add("d12", "visit", "National Palace of Culture", {
    placeId: place("National Palace of Culture"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Optional modernist landmark and park.",
  });
  add("d12", "leg", "Local train", {
    placeId: place("Sofia Central Railway Station"),
    toPlaceId: place("Plovdiv"),
    mode: "train",
    note: "Sofia → Plovdiv in the afternoon.",
  });
  add("d12", "stay", "Hotel in Plovdiv", {
    placeId: place("Hotel Dafi Plovdiv"),
    costMinor: 10400,
    costCurrency: CURRENCY,
    booked: true,
    note: "Intrepid hotel stay in the Old Town.",
  });

  // Day 13 in Plovdiv and aboard the overnight sleeper.
  add("d13", "visit", "Old Plovdiv", {
    placeId: place("Roman Theatre Plovdiv"),
    durationMin: LONG_VISIT_DURATION_MIN,
    note: "Roman theatre and Nebet Tepe walk.",
  });
  add("d13", "visit", "Ancient Stadium of Philippopolis", {
    placeId: place("Ancient Stadium of Philippopolis"),
    durationMin: SHORT_DURATION_MIN,
    note: "Roman stadium ruins beneath the main pedestrian street.",
  });
  add("d13", "meal", "Kapana District lunch", {
    placeId: place("Kapana District"),
    costMinor: 2600,
    costCurrency: CURRENCY,
    note: "Creative quarter cafés and lunch spots.",
  });
  add("d13", "visit", "Nebet Tepe sunset", {
    placeId: place("Nebet Tepe"),
    isIdea: true,
    durationMin: SUNSET_VISIT_DURATION_MIN,
    note: "Optional hilltop viewpoint over the Old Town.",
  });
  add("d13", "note", "Free afternoon", {
    placeId: place("Plovdiv"),
    note: "Pick up provisions for the night.",
  });
  add("d13", "leg", "Sleeper to Istanbul", {
    placeId: place("Plovdiv"),
    toPlaceId: place("Istanbul"),
    mode: "train",
    note: "Plovdiv → Istanbul. Shared four-berth couchette. Keep passport ready for checks after midnight. Delays possible.",
  });

  // Day 14 in Istanbul.
  add("d14", "note", "Morning arrival", {
    placeId: place("Istanbul"),
    note: "Drop bags at the hotel. Breakfast is extra.",
  });
  add("d14", "visit", "Old City walk", {
    placeId: place("Blue Mosque"),
    durationMin: LONG_VISIT_DURATION_MIN,
    note: "Blue Mosque, Hippodrome and Milion. Free afternoon.",
  });
  add("d14", "visit", "Hippodrome", {
    placeId: place("Hippodrome"),
    durationMin: BRIEF_VISIT_DURATION_MIN,
    note: "Obelisks and the German Fountain beside the Blue Mosque.",
  });
  add("d14", "visit", "Hagia Sophia", {
    placeId: place("Hagia Sophia"),
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 95000,
    costCurrency: "TRY",
    booked: true,
    note: "Dynamic TRY rate from trip.fxRates.",
  });
  add("d14", "meal", "Grand Bazaar tea and baklava", {
    placeId: place("Grand Bazaar"),
    durationMin: SHORT_DURATION_MIN,
    costMinor: 42000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    note: "Fixed TRY rate for tea and baklava inside the bazaar.",
  });
  add("d14", "meal", "Eminönü balık ekmek", {
    placeId: place("Spice Bazaar"),
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 15000,
    costCurrency: "TRY",
    note: "Grilled mackerel sandwich by the waterfront; dynamic TRY rate.",
  });
  add("d14", "leg", "Bosphorus ferry", {
    placeId: place("Eminönü Ferry Pier"),
    toPlaceId: place("Kadıköy Market"),
    mode: "ferry",
    costMinor: 8500,
    costCurrency: "TRY",
    note: "Cross to the Asian side with views of the old city skyline.",
  });
  add("d14", "visit", "Kadıköy market stroll", {
    placeId: place("Kadıköy Market"),
    durationMin: WALK_DURATION_MIN,
    note: "Produce lanes, meyhane streets and ferry terminal.",
  });
  add("d14", "stay", "Hotel in Istanbul", {
    placeId: place("Hotel Ibrahim Pasha"),
    costMinor: 650000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    booked: true,
    note: "Night of Day 14 · Sultanahmet; fixed TRY rate locked at booking.",
  });
  add("d14", "visit", "Galata Tower sunset", {
    placeId: place("Galata Tower"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 30000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    note: "Optional tower viewpoint over the Golden Horn.",
  });
  add("d14", "visit", "Taksim Square evening", {
    placeId: place("Taksim Square"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Optional evening walk up Istiklal Street.",
  });
  add("d14", "visit", "Karaköy waterfront", {
    placeId: place("Karaköy Ferry Pier"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    note: "Optional ferry hop and waterfront café stop.",
  });
  add("d14", "visit", "Ortaköy Mosque photo stop", {
    placeId: place("Ortaköy Mosque"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Optional Bosphorus bridge viewpoint.",
  });

  // Day 15 in Istanbul.
  add("d15", "note", "Tour ends after breakfast", {
    placeId: place("Istanbul"),
    note: "Morning finish; exact checkout time to confirm. Arrange extra nights separately.",
  });
  add("d15", "visit", "Topkapi Palace treasury", {
    placeId: place("Topkapi Palace"),
    isIdea: true,
    durationMin: FULL_VISIT_DURATION_MIN,
    costMinor: 120000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    note: "Optional morning visit before departure; fixed TRY rate.",
  });
  add("d15", "meal", "Moda Çay Bahçesi breakfast", {
    placeId: place("Moda Çay Bahçesi"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 18000,
    costCurrency: "TRY",
    note: "Optional Asian-side breakfast overlooking the Marmara; dynamic TRY rate.",
  });
  add("d15", "visit", "Kılıç Ali Paşa Hamamı", {
    placeId: place("Kılıç Ali Paşa Hamamı"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    costMinor: 98000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    note: "Optional traditional hammam; fixed TRY rate.",
  });

  // Day 15 in Istanbul ends the tour; the departure flight is on its own optional day.
  add("after", "leg", "Fly from Istanbul", {
    placeId: place("Istanbul"),
    toPlaceId: place("Sydney"),
    mode: "flight",
    costMinor: 142000,
    costCurrency: "AUD",
    note: "Istanbul → Sydney. Book separately. Confirm the departure airport and allow time for the transfer and check-in. Dynamic AUD rate from trip.fxRates.",
  });

  // Unscheduled loose thoughts stay in the notebook until the traveller places them.
  add(undefined, "visit", "Uncommon Paris walk", {
    placeId: place("Paris"),
    isIdea: true,
    costMinor: UNCOMMON_PARIS_WALK_MINOR,
    durationMin: UNCOMMON_PARIS_WALK_DURATION_MIN,
    note: "Optional · advance booking required. Schedule before the welcome meeting.",
  });
  add(undefined, "stay", "Extra night in Paris", {
    placeId: place("Paris"),
    isIdea: true,
    costMinor: 18500,
    costCurrency: CURRENCY,
    note: "Consider arriving a day early to allow for flight delays.",
  });
  add(undefined, "stay", "Stay longer in Istanbul", {
    placeId: place("Istanbul"),
    isIdea: true,
    costMinor: 650000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    note: "Check accommodation before booking the return flight.",
  });
  add(undefined, "visit", "Musée d'Orsay rainy afternoon", {
    placeId: place("Musée d'Orsay"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 1600,
    costCurrency: CURRENCY,
    note: "Loose idea · impressionist collection in the former railway station.",
  });
  add(undefined, "meal", "Café de Flore people-watching", {
    placeId: place("Café de Flore"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 1800,
    costCurrency: CURRENCY,
    note: "Loose idea · Saint-Germain-des-Prés café stop.",
  });
  add(undefined, "visit", "Sacré-Cœur sunrise viewpoint", {
    placeId: place("Sacré-Cœur"),
    isIdea: true,
    durationMin: SUNSET_VISIT_DURATION_MIN,
    note: "Loose idea · early climb through Montmartre.",
  });
  add(undefined, "meal", "Café Tambosi coffee", {
    placeId: place("Café Tambosi"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 1400,
    costCurrency: CURRENCY,
    note: "Loose idea · Hofgarten terrace coffee in Munich.",
  });
  add(undefined, "visit", "Isar River cycle picnic", {
    placeId: place("Isar River"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    note: "Loose idea · rent a bike and follow the river south.",
  });
  add(undefined, "visit", "Kunsthistorisches Museum rainy day", {
    placeId: place("Kunsthistorisches Museum"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 2100,
    costCurrency: CURRENCY,
    note: "Loose idea · old masters and imperial collections in Vienna.",
  });
  add(undefined, "visit", "Donaukanal sunset walk", {
    placeId: place("Donaukanal"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Loose idea · riverside bars and street art between the bridges.",
  });
  add(undefined, "visit", "Citadella viewpoint", {
    placeId: place("Citadella"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Loose idea · Gellért Hill panorama over Budapest.",
  });
  add(undefined, "visit", "Rudas Baths thermal soak", {
    placeId: place("Rudas Baths"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    costMinor: 650000,
    costCurrency: "HUF",
    fxRateFixed: HUF_FIXED_RATE,
    note: "Loose idea · Ottoman-era baths with a rooftop pool; fixed HUF rate.",
  });
  add(undefined, "meal", "Instant-Fogas ruin bar", {
    placeId: place("Instant-Fogas"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    costMinor: 480000,
    costCurrency: "HUF",
    note: "Loose idea · labyrinth night spot; dynamic HUF rate.",
  });
  add(undefined, "visit", "Ada Ciganlija cycle picnic", {
    placeId: place("Ada Ciganlija"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    note: "Loose idea · river island beach and bike loop in Belgrade.",
  });
  add(undefined, "meal", "Zemun riverside dinner", {
    placeId: place("Zemun"),
    isIdea: true,
    durationMin: WALK_DURATION_MIN,
    costMinor: 240000,
    costCurrency: "RSD",
    note: "Loose idea · Danube fish restaurant in Zemun; dynamic RSD rate.",
  });
  add(undefined, "visit", "Museum of Contemporary Art Belgrade", {
    placeId: place("Museum of Contemporary Art Belgrade"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 60000,
    costCurrency: "RSD",
    note: "Loose idea · Ušće riverside museum; dynamic RSD rate.",
  });
  add(undefined, "visit", "Ortaköy Mosque Bosphorus view", {
    placeId: place("Ortaköy Mosque"),
    isIdea: true,
    durationMin: SHORT_DURATION_MIN,
    note: "Loose idea · waterfront mosque beneath the suspension bridge.",
  });
  add(undefined, "meal", "Moda Çay Bahçesi sunset tea", {
    placeId: place("Moda Çay Bahçesi"),
    isIdea: true,
    durationMin: BRIEF_VISIT_DURATION_MIN,
    costMinor: 12000,
    costCurrency: "TRY",
    note: "Loose idea · Kadıköy tea garden by the sea; dynamic TRY rate.",
  });
  add(undefined, "visit", "Topkapi Palace Harem", {
    placeId: place("Topkapi Palace"),
    isIdea: true,
    durationMin: LONG_VISIT_DURATION_MIN,
    costMinor: 140000,
    costCurrency: "TRY",
    fxRateFixed: TRY_FIXED_RATE,
    note: "Loose idea · add the Harem wing; fixed TRY rate.",
  });

  return {
    id: id(),
    revision: 0,
    title: TRIP_TITLE,
    currency: CURRENCY,
    window: TRIP_WINDOW,
    source: SOURCE,
    fxRates: {
      HUF: manualRate(HUF_FX_RATE),
      RSD: manualRate(RSD_FX_RATE),
      TRY: manualRate(TRY_FX_RATE),
      AUD: manualRate(AUD_FX_RATE),
    },
    days,
    entries,
    places,
  };
}
