// Bundled zero-dependency offline country cheat-sheets and field card presets.
import type { Trip } from "./types.ts";
import { isTransitDay } from "./dayLabels.ts";

export type TapWaterSafety = "safe" | "caution" | "avoid";
export type DrivingSide = "right" | "left";
export type FieldCardCategory = "allergy" | "dietary" | "medical" | "emergency";

export interface CountryEmergency {
  unified?: string;
  police: string;
  ambulance: string;
  fire: string;
}

export interface CountryPhrase {
  meaning: string;
  local: string;
  phonetic?: string;
}

export interface CountryEssential {
  code: string;
  name: string;
  currency: string;
  plugs: string;
  emergency: CountryEmergency;
  tapWater: TapWaterSafety;
  tapWaterNote: string;
  tipping: string;
  drivingSide: DrivingSide;
  transitNote: string;
  phrases: readonly CountryPhrase[];
  cities: readonly string[];
  bounds: readonly [minLat: number, minLon: number, maxLat: number, maxLon: number];
}

export interface FieldCardPreset {
  id: string;
  label: string;
  category: FieldCardCategory;
  headline: string;
  detail: string;
  severity: "critical" | "important" | "info";
}

export interface FieldCardInput {
  presetId?: string;
  headline: string;
  detail?: string;
  contactName?: string;
  contactPhone?: string;
  bloodType?: string;
  medications?: string;
  notes?: string;
  category?: FieldCardCategory;
}

export interface FieldCardCountryLine {
  code: string;
  name: string;
  emergencyUnified?: string;
  ambulance: string;
  helpPhrase: string;
  helpPhonetic?: string;
}

export interface FieldCardDisplay {
  category: FieldCardCategory;
  badge: string;
  headline: string;
  detail?: string;
  metaLines: string[];
  countryLines: FieldCardCountryLine[];
  plainText: string;
}

const COUNTRY_GUIDES: readonly CountryEssential[] = [
  // Route countries for the default Paris -> Istanbul example trip first.
  {
    code: "FR",
    name: "France",
    currency: "EUR (€)",
    plugs: "Type C / E · 230V 50Hz",
    emergency: { unified: "112", police: "17", ambulance: "15", fire: "18" },
    tapWater: "safe",
    tapWaterNote: "Safe nationwide; ask for a carafe d'eau in restaurants.",
    tipping: "Service included; round up or leave 5–10% for great service.",
    drivingSide: "right",
    transitNote: "Navigo Easy or contactless passes on metro; keep ticket until exit.",
    phrases: [
      { meaning: "Hello", local: "Bonjour", phonetic: "bohn-zhoor" },
      { meaning: "Thank you", local: "Merci", phonetic: "mehr-see" },
      { meaning: "Excuse me / Sorry", local: "Excusez-moi", phonetic: "ehk-skew-zay mwah" },
      {
        meaning: "Where is the station?",
        local: "Ou est la gare ?",
        phonetic: "oo eh lah gahr",
      },
      {
        meaning: "Check / bill please",
        local: "L'addition, s'il vous plait",
        phonetic: "lah-dee-syohn",
      },
      {
        meaning: "Help / I need a doctor",
        local: "A l'aide ! J'ai besoin d'un medecin.",
        phonetic: "ah lehd / zhay buh-zwahn duhn mehd-sahn",
      },
    ],
    cities: [
      "paris",
      "strasbourg",
      "lyon",
      "marseille",
      "bordeaux",
      "toulouse",
      "lille",
      "nantes",
      "avignon",
      "colmar",
      "chamonix",
      "annecy",
      "cannes",
      "montpellier",
      "cote d'azur",
      "cdg",
      "ory",
      "nce",
    ],
    bounds: [41.33, -5.14, 51.09, 9.56],
  },
  {
    code: "DE",
    name: "Germany",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "110", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Excellent tap water; ask for Leitungswasser if not bottled.",
    tipping: "Round up 5–10% directly to the server when paying.",
    drivingSide: "right",
    transitNote: "DB Navigator tickets or regional transit apps; validate paper tickets.",
    phrases: [
      { meaning: "Hello", local: "Hallo", phonetic: "hah-loh" },
      { meaning: "Thank you", local: "Danke", phonetic: "dahn-kuh" },
      { meaning: "Excuse me / Sorry", local: "Entschuldigung", phonetic: "ent-shool-dee-goong" },
      {
        meaning: "Where is the station?",
        local: "Wo ist der Bahnhof?",
        phonetic: "voh ist dair bahn-hohf",
      },
      {
        meaning: "Check / bill please",
        local: "Die Rechnung, bitte",
        phonetic: "dee rekh-noong bit-tuh",
      },
      {
        meaning: "Help / I need a doctor",
        local: "Hilfe! Ich brauche einen Arzt.",
        phonetic: "hil-fuh / ikh brow-khuh eye-nen ahrtst",
      },
    ],
    cities: [
      "munich",
      "munchen",
      "berlin",
      "hamburg",
      "frankfurt",
      "cologne",
      "koln",
      "dusseldorf",
      "stuttgart",
      "nuremberg",
      "nurnberg",
      "dresden",
      "heidelberg",
      "leipzig",
      "bremen",
      "hannover",
      "fra",
      "muc",
      "ber",
    ],
    bounds: [47.27, 5.87, 55.06, 15.04],
  },
  {
    code: "AT",
    name: "Austria",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "133", ambulance: "144", fire: "122" },
    tapWater: "safe",
    tapWaterNote: "Alpine tap water is safe and crisp everywhere.",
    tipping: "Round up 5–10% directly when telling the server the total.",
    drivingSide: "right",
    transitNote: "OBB and WienMobil tickets work across U-Bahn, tram, and bus; validate.",
    phrases: [
      { meaning: "Hello", local: "Gruss Gott / Hallo", phonetic: "groos goht" },
      { meaning: "Thank you", local: "Danke", phonetic: "dahn-kuh" },
      { meaning: "Excuse me / Sorry", local: "Entschuldigung", phonetic: "ent-shool-dee-goong" },
      {
        meaning: "Where is the station?",
        local: "Wo ist der Bahnhof?",
        phonetic: "voh ist dair bahn-hohf",
      },
      { meaning: "Check / bill please", local: "Zahlen, bitte", phonetic: "tsah-len bit-tuh" },
      {
        meaning: "Help / I need a doctor",
        local: "Hilfe! Ich brauche einen Arzt.",
        phonetic: "hil-fuh / ikh brow-khuh eye-nen ahrtst",
      },
    ],
    cities: [
      "vienna",
      "wien",
      "salzburg",
      "innsbruck",
      "graz",
      "hallstatt",
      "linz",
      "klagenfurt",
      "vie",
      "szg",
    ],
    bounds: [46.37, 9.53, 49.02, 17.16],
  },
  {
    code: "HU",
    name: "Hungary",
    currency: "HUF (Ft)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "107", ambulance: "104", fire: "105" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink in Budapest and major towns.",
    tipping: "10–12% if no service charge is already printed on the bill.",
    drivingSide: "right",
    transitNote: "BudapestGO app or contactless Pay&GO on airport bus; validate paper.",
    phrases: [
      { meaning: "Hello", local: "Szia / Jo napot", phonetic: "see-ah / yoh nah-poht" },
      { meaning: "Thank you", local: "Koszonom", phonetic: "kuh-suh-nuhm" },
      { meaning: "Excuse me / Sorry", local: "Elnezest", phonetic: "el-nay-zaysht" },
      {
        meaning: "Where is the station?",
        local: "Hol van az allomas?",
        phonetic: "hohl vahn ahz ah-loh-mahsh",
      },
      {
        meaning: "Check / bill please",
        local: "A szamlat kerem",
        phonetic: "ah sahm-laht kay-rem",
      },
      {
        meaning: "Help / I need a doctor",
        local: "Segitseg! Orvosra van szuksegem.",
        phonetic: "sheh-geet-shayg / ohr-vohsh-rah",
      },
    ],
    cities: ["budapest", "debrecen", "szeged", "pecs", "gyor", "eger", "bud"],
    bounds: [45.74, 16.11, 48.59, 22.9],
  },
  {
    code: "RS",
    name: "Serbia",
    currency: "RSD (din.)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { police: "192", ambulance: "194", fire: "193" },
    tapWater: "safe",
    tapWaterNote: "Safe in Belgrade and Novi Sad; check locally in smaller towns.",
    tipping: "Round up or leave around 10% in cash for sit-down meals.",
    drivingSide: "right",
    transitNote: "Belgrade city transit is free on most public lines; intercity uses cash or app.",
    phrases: [
      { meaning: "Hello", local: "Zdravo", phonetic: "zdrah-voh" },
      { meaning: "Thank you", local: "Hvala", phonetic: "hvah-lah" },
      { meaning: "Excuse me / Sorry", local: "Izvinite", phonetic: "eez-vee-nee-teh" },
      {
        meaning: "Where is the station?",
        local: "Gde je stanica?",
        phonetic: "gdeh yeh stah-nee-tsah",
      },
      { meaning: "Check / bill please", local: "Racun, molim", phonetic: "rah-choon moh-leem" },
      {
        meaning: "Help / I need a doctor",
        local: "Upomoc! Treba mi lekar.",
        phonetic: "oo-poh-mohts / treh-bah mee leh-kahr",
      },
    ],
    cities: ["belgrade", "beograd", "novi sad", "nis", "subotica", "kragujevac", "beg"],
    bounds: [42.23, 18.85, 46.19, 23.01],
  },
  {
    code: "BG",
    name: "Bulgaria",
    currency: "BGN (lv)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "166", ambulance: "150", fire: "160" },
    tapWater: "safe",
    tapWaterNote: "Generally safe in Sofia and Plovdiv; bottled is cheap if unsure.",
    tipping: "About 10% in restaurants; cash is preferred for tips.",
    drivingSide: "right",
    transitNote: "Tap a contactless card directly on Sofia metro gates and buses.",
    phrases: [
      { meaning: "Hello", local: "Zdraveyte", phonetic: "zdrah-vay-teh" },
      { meaning: "Thank you", local: "Blagodarya", phonetic: "blah-goh-dah-ryah" },
      { meaning: "Excuse me / Sorry", local: "Izvinete", phonetic: "eez-vee-neh-teh" },
      {
        meaning: "Where is the station?",
        local: "Kade e garata?",
        phonetic: "kah-deh eh gah-rah-tah",
      },
      {
        meaning: "Check / bill please",
        local: "Smetkata, molya",
        phonetic: "smet-kah-tah moh-lyah",
      },
      {
        meaning: "Help / I need a doctor",
        local: "Pomosht! Tryabva mi lekar.",
        phonetic: "poh-mosht / tryahb-vah mee leh-kahr",
      },
    ],
    cities: ["sofia", "plovdiv", "varna", "burgas", "veliko tarnovo", "sof"],
    bounds: [41.24, 22.36, 44.22, 28.61],
  },
  {
    code: "TR",
    name: "Turkey",
    currency: "TRY (₺)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "155", ambulance: "112", fire: "110" },
    tapWater: "avoid",
    tapWaterNote: "Use bottled water for drinking; brushing teeth is fine in cities.",
    tipping: "5–10% at casual spots, 10–15% at sit-down restaurants.",
    drivingSide: "right",
    transitNote: "Load an Istanbulkart for metro, tram, Marmaray, and Bosphorus ferries.",
    phrases: [
      { meaning: "Hello", local: "Merhaba", phonetic: "mehr-hah-bah" },
      { meaning: "Thank you", local: "Tesekkur ederim", phonetic: "teh-shek-koor eh-deh-reem" },
      { meaning: "Excuse me / Sorry", local: "Affedersiniz", phonetic: "ah-feh-dehr-see-neez" },
      {
        meaning: "Where is the station?",
        local: "Istasyon nerede?",
        phonetic: "ees-tahs-yohn neh-reh-deh",
      },
      { meaning: "Check / bill please", local: "Hesap, lutfen", phonetic: "heh-sahp loot-fen" },
      {
        meaning: "Help / I need a doctor",
        local: "Imdat! Doktora ihtiyacim var.",
        phonetic: "eem-daht / dohk-toh-rah eeh-tee-yah-jum vahr",
      },
    ],
    cities: [
      "istanbul",
      "ankara",
      "izmir",
      "antalya",
      "cappadocia",
      "goreme",
      "ephesus",
      "selcuk",
      "pamukkale",
      "bodrum",
      "fethiye",
      "bursa",
      "ist",
      "saw",
    ],
    bounds: [35.81, 25.67, 42.11, 44.82],
  },

  // Oceania
  {
    code: "AU",
    name: "Australia",
    currency: "AUD ($)",
    plugs: "Type I · 230V 50Hz",
    emergency: { unified: "000", police: "000", ambulance: "000", fire: "000" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink nationwide; free refill stations are common.",
    tipping: "Not expected; optional 10% for standout table service.",
    drivingSide: "left",
    transitNote:
      "Contactless cards work on Sydney, Melbourne, and Brisbane rail; Myki in Melbourne.",
    phrases: [
      { meaning: "Hello", local: "Hello / G'day" },
      { meaning: "Thank you", local: "Thanks" },
      { meaning: "Excuse me / Sorry", local: "Excuse me" },
      { meaning: "Where is the station?", local: "Where is the train station?" },
      { meaning: "Check / bill please", local: "Could we get the bill, please?" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: [
      "sydney",
      "melbourne",
      "brisbane",
      "perth",
      "adelaide",
      "canberra",
      "hobart",
      "cairns",
      "gold coast",
      "darwin",
      "syd",
      "mel",
      "bne",
      "per",
      "adl",
      "cbr",
    ],
    bounds: [-43.63, 113.34, -10.67, 153.64],
  },
  {
    code: "NZ",
    name: "New Zealand",
    currency: "NZD ($)",
    plugs: "Type I · 230V 50Hz",
    emergency: { unified: "111", police: "111", ambulance: "111", fire: "111" },
    tapWater: "safe",
    tapWaterNote: "Safe across cities and towns; boil backcountry stream water.",
    tipping: "Not expected; appreciated only for exceptional service.",
    drivingSide: "left",
    transitNote: "AT HOP in Auckland, Snapper in Wellington, or contactless on newer buses.",
    phrases: [
      { meaning: "Hello", local: "Kia ora / Hello", phonetic: "kee-ah oh-rah" },
      { meaning: "Thank you", local: "Nga mihi / Thank you", phonetic: "ngah mee-hee" },
      { meaning: "Excuse me / Sorry", local: "Excuse me" },
      { meaning: "Where is the station?", local: "Where is the station?" },
      { meaning: "Check / bill please", local: "The bill, please" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: [
      "auckland",
      "wellington",
      "christchurch",
      "queenstown",
      "rotorua",
      "dunedin",
      "wanaka",
      "akl",
      "wlg",
      "chc",
      "zqn",
    ],
    bounds: [-47.29, 166.43, -34.39, 178.58],
  },

  // East & Southeast Asia
  {
    code: "JP",
    name: "Japan",
    currency: "JPY (¥)",
    plugs: "Type A / B · 100V 50/60Hz",
    emergency: { police: "110", ambulance: "119", fire: "119" },
    tapWater: "safe",
    tapWaterNote: "Safe nationwide; free water or tea is standard in restaurants.",
    tipping: "Do not tip; great service is included and tips may be returned.",
    drivingSide: "left",
    transitNote: "Use Suica, Pasmo, or ICOCA (physical or Apple Wallet) on trains and buses.",
    phrases: [
      { meaning: "Hello", local: "こんにちは", phonetic: "konnichiwa" },
      { meaning: "Thank you", local: "ありがとうございます", phonetic: "arigatou gozaimasu" },
      { meaning: "Excuse me / Sorry", local: "すみません", phonetic: "sumimasen" },
      {
        meaning: "Where is the station?",
        local: "駅はどこですか？",
        phonetic: "eki wa doko desu ka",
      },
      {
        meaning: "Check / bill please",
        local: "お会計お願いします",
        phonetic: "okaikei onegaishimasu",
      },
      {
        meaning: "Help / I need a doctor",
        local: "助けてください！医者が必要です。",
        phonetic: "tasukete kudasai / isha ga hitsuyou desu",
      },
    ],
    cities: [
      "tokyo",
      "kyoto",
      "osaka",
      "hiroshima",
      "sapporo",
      "fukuoka",
      "nara",
      "kanazawa",
      "hakone",
      "yokohama",
      "nagoya",
      "okinawa",
      "naha",
      "kobe",
      "nrt",
      "hnd",
      "kix",
      "cts",
      "fuk",
    ],
    bounds: [30.9, 129.4, 45.55, 145.82],
  },
  {
    code: "KR",
    name: "South Korea",
    currency: "KRW (₩)",
    plugs: "Type C / F · 220V 60Hz",
    emergency: { police: "112", ambulance: "119", fire: "119" },
    tapWater: "safe",
    tapWaterNote: "Safe in major cities; filtered water is freely provided in eateries.",
    tipping: "No tipping; staff rarely accept gratuities.",
    drivingSide: "right",
    transitNote: "Buy and top up a T-money card with cash for subways, buses, and taxis.",
    phrases: [
      { meaning: "Hello", local: "안녕하세요", phonetic: "annyeonghaseyo" },
      { meaning: "Thank you", local: "감사합니다", phonetic: "gamsahamnida" },
      { meaning: "Excuse me / Sorry", local: "실례합니다", phonetic: "sillyehamnida" },
      {
        meaning: "Where is the station?",
        local: "역이 어디에 있어요?",
        phonetic: "yeogi eodie isseoyo",
      },
      { meaning: "Check / bill please", local: "계산서 주세요", phonetic: "gyesanseo juseyo" },
      {
        meaning: "Help / I need a doctor",
        local: "도와주세요! 의사가 필요해요.",
        phonetic: "dowajuseyo / uisaga piryohaeyo",
      },
    ],
    cities: ["seoul", "busan", "jeju", "gyeongju", "incheon", "daegu", "icn", "gmp"],
    bounds: [33.11, 125.06, 38.61, 129.35],
  },
  {
    code: "TW",
    name: "Taiwan",
    currency: "TWD (NT$)",
    plugs: "Type A / B · 110V 60Hz",
    emergency: { police: "110", ambulance: "119", fire: "119" },
    tapWater: "caution",
    tapWaterNote: "Boil or use filtered water; refill stations are common in MRT stations.",
    tipping: "No tipping; some upscale spots add a 10% service charge.",
    drivingSide: "right",
    transitNote: "EasyCard covers MRT, buses, YouBike, TRA local trains, and convenience stores.",
    phrases: [
      { meaning: "Hello", local: "你好", phonetic: "ni hao" },
      { meaning: "Thank you", local: "謝謝", phonetic: "xie xie" },
      { meaning: "Excuse me / Sorry", local: "不好意思", phonetic: "bu hao yi si" },
      {
        meaning: "Where is the station?",
        local: "請問車站在哪裡？",
        phonetic: "qing wen chezhan zai nali",
      },
      { meaning: "Check / bill please", local: "買單", phonetic: "mai dan" },
      {
        meaning: "Help / I need a doctor",
        local: "救命！我需要看醫生。",
        phonetic: "jiuming / wo xuyao kan yisheng",
      },
    ],
    cities: ["taipei", "taichung", "tainan", "kaohsiung", "jiufen", "hualien", "tpe"],
    bounds: [21.9, 120.03, 25.3, 122.01],
  },
  {
    code: "SG",
    name: "Singapore",
    currency: "SGD (S$)",
    plugs: "Type G · 230V 50Hz",
    emergency: { police: "999", ambulance: "995", fire: "995" },
    tapWater: "safe",
    tapWaterNote: "Tap water is safe and strictly regulated nationwide.",
    tipping: "No tipping; restaurants usually add 10% service charge plus GST.",
    drivingSide: "left",
    transitNote: "Tap any contactless bank card on MRT and buses; no transit card required.",
    phrases: [
      { meaning: "Hello", local: "Hello" },
      { meaning: "Thank you", local: "Thank you / Terima kasih" },
      { meaning: "Excuse me / Sorry", local: "Excuse me" },
      { meaning: "Where is the station?", local: "Where is the MRT station?" },
      { meaning: "Check / bill please", local: "Bill, please" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: ["singapore", "sentosa", "changi", "sin"],
    bounds: [1.16, 103.6, 1.47, 104.04],
  },
  {
    code: "TH",
    name: "Thailand",
    currency: "THB (฿)",
    plugs: "Type A / B / C / O · 220–230V 50Hz",
    emergency: { police: "191", ambulance: "1669", fire: "199" },
    tapWater: "avoid",
    tapWaterNote: "Drink bottled or filtered water; ice at modern venues is usually filtered.",
    tipping: "Round up small bills; 10% at nicer restaurants without service charge.",
    drivingSide: "left",
    transitNote: "Contactless cards work on Bangkok MRT; Rabbit card or single tokens for BTS.",
    phrases: [
      { meaning: "Hello", local: "สวัสดี", phonetic: "sawatdee" },
      { meaning: "Thank you", local: "ขอบคุณ", phonetic: "khop khun" },
      { meaning: "Excuse me / Sorry", local: "ขอโทษ", phonetic: "kho thot" },
      { meaning: "Where is the station?", local: "สถานีอยู่ที่ไหน", phonetic: "sathani yu thi nai" },
      { meaning: "Check / bill please", local: "เช็คบิลด้วย", phonetic: "chek bin duai" },
      {
        meaning: "Help / I need a doctor",
        local: "ช่วยด้วย ต้องการหมอ",
        phonetic: "chuai duai / tongkan mo",
      },
    ],
    cities: [
      "bangkok",
      "chiang mai",
      "chiang rai",
      "phuket",
      "krabi",
      "koh samui",
      "ayutthaya",
      "pattaya",
      "bkk",
      "hkt",
      "cnx",
    ],
    bounds: [5.61, 97.34, 20.47, 105.64],
  },
  {
    code: "VN",
    name: "Vietnam",
    currency: "VND (₫)",
    plugs: "Type A / C / D · 220V 50Hz",
    emergency: { police: "113", ambulance: "115", fire: "114" },
    tapWater: "avoid",
    tapWaterNote: "Always drink bottled or boiled water.",
    tipping: "Not mandatory; rounding up or 5–10% is appreciated at nicer venues.",
    drivingSide: "right",
    transitNote: "Use Grab app for fixed-fare rides and keep small cash notes for buses.",
    phrases: [
      { meaning: "Hello", local: "Xin chao", phonetic: "sin chow" },
      { meaning: "Thank you", local: "Cam on", phonetic: "gahm uhn" },
      { meaning: "Excuse me / Sorry", local: "Xin loi", phonetic: "sin loy" },
      {
        meaning: "Where is the station?",
        local: "Ga o dau?",
        phonetic: "gah uh dow",
      },
      { meaning: "Check / bill please", local: "Tinh tien", phonetic: "ting tee-en" },
      {
        meaning: "Help / I need a doctor",
        local: "Cuu toi! Toi can bac si.",
        phonetic: "koo toy / toy kahn bahk see",
      },
    ],
    cities: [
      "hanoi",
      "ho chi minh",
      "saigon",
      "hoi an",
      "da nang",
      "hue",
      "ha long",
      "nha trang",
      "phu quoc",
      "sapa",
      "sgn",
      "han",
      "dad",
    ],
    bounds: [8.56, 102.14, 23.39, 109.47],
  },
  {
    code: "ID",
    name: "Indonesia",
    currency: "IDR (Rp)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "110", ambulance: "118", fire: "113" },
    tapWater: "avoid",
    tapWaterNote: "Drink sealed bottled or filtered water only.",
    tipping: "Optional; 5–10% if no service charge is included.",
    drivingSide: "left",
    transitNote: "Use Grab or Gojek for rides; JakLingko or e-money cards on Jakarta transit.",
    phrases: [
      { meaning: "Hello", local: "Halo", phonetic: "hah-loh" },
      { meaning: "Thank you", local: "Terima kasih", phonetic: "teh-ree-mah kah-seeh" },
      { meaning: "Excuse me / Sorry", local: "Permisi / Maaf", phonetic: "pehr-mee-see / mah-ahf" },
      {
        meaning: "Where is the station?",
        local: "Di mana stasiun?",
        phonetic: "dee mah-nah stah-see-oon",
      },
      { meaning: "Check / bill please", local: "Minta bon, ya", phonetic: "meen-tah bohn yah" },
      {
        meaning: "Help / I need a doctor",
        local: "Tolong! Saya butuh dokter.",
        phonetic: "toh-long / sah-yah boo-tooh dok-tehr",
      },
    ],
    cities: [
      "bali",
      "ubud",
      "denpasar",
      "canggu",
      "seminyak",
      "jakarta",
      "yogyakarta",
      "lombok",
      "bandung",
      "surabaya",
      "cgk",
      "dps",
    ],
    bounds: [-11.01, 95.01, 5.91, 141.02],
  },
  {
    code: "MY",
    name: "Malaysia",
    currency: "MYR (RM)",
    plugs: "Type G · 240V 50Hz",
    emergency: { unified: "999", police: "999", ambulance: "999", fire: "994" },
    tapWater: "caution",
    tapWaterNote: "Treated in cities, though bottled or boiled water is recommended.",
    tipping: "Not expected; 10% service charge is often already included.",
    drivingSide: "left",
    transitNote: "Touch 'n Go card or tokens for Kuala Lumpur MRT/LRT; Grab is cheap.",
    phrases: [
      { meaning: "Hello", local: "Halo / Selamat pagi", phonetic: "seh-lah-maht pah-gee" },
      { meaning: "Thank you", local: "Terima kasih", phonetic: "teh-ree-mah kah-seeh" },
      { meaning: "Excuse me / Sorry", local: "Maaf / Tumpang lalu", phonetic: "mah-ahf" },
      {
        meaning: "Where is the station?",
        local: "Di mana stesen?",
        phonetic: "dee mah-nah steh-sen",
      },
      { meaning: "Check / bill please", local: "Minta bil", phonetic: "meen-tah bil" },
      {
        meaning: "Help / I need a doctor",
        local: "Tolong! Saya perlukan doktor.",
        phonetic: "toh-long / sah-yah pehr-loo-kan dok-tohr",
      },
    ],
    cities: [
      "kuala lumpur",
      "penang",
      "georgetown",
      "langkawi",
      "malacca",
      "melaka",
      "kota kinabalu",
      "kuching",
      "kul",
      "pen",
    ],
    bounds: [0.85, 99.64, 7.36, 119.27],
  },
  {
    code: "IN",
    name: "India",
    currency: "INR (₹)",
    plugs: "Type C / D / M · 230V 50Hz",
    emergency: { unified: "112", police: "100", ambulance: "108", fire: "101" },
    tapWater: "avoid",
    tapWaterNote: "Use sealed bottled or UV-filtered water everywhere.",
    tipping: "10% at sit-down restaurants when no service charge applies.",
    drivingSide: "left",
    transitNote: "Delhi/Mumbai metros accept QR tickets; use Uber/Ola for metered rides.",
    phrases: [
      { meaning: "Hello", local: "नमस्ते", phonetic: "namaste" },
      { meaning: "Thank you", local: "धन्यवाद", phonetic: "dhanyavaad" },
      { meaning: "Excuse me / Sorry", local: "माफ़ कीजिए", phonetic: "maaf kijiye" },
      { meaning: "Where is the station?", local: "स्टेशन कहाँ है?", phonetic: "station kahan hai" },
      { meaning: "Check / bill please", local: "बिल दीजिए", phonetic: "bill dijiye" },
      {
        meaning: "Help / I need a doctor",
        local: "मदद कीजिए! मुझे डॉक्टर चाहिए।",
        phonetic: "madad kijiye / mujhe doctor chahiye",
      },
    ],
    cities: [
      "delhi",
      "new delhi",
      "mumbai",
      "bengaluru",
      "bangalore",
      "jaipur",
      "agra",
      "varanasi",
      "udaipur",
      "goa",
      "kochi",
      "kolkata",
      "chennai",
      "hyderabad",
      "del",
      "bom",
      "blr",
    ],
    bounds: [6.75, 68.18, 35.5, 97.4],
  },

  // Rest of Europe
  {
    code: "GB",
    name: "United Kingdom",
    currency: "GBP (£)",
    plugs: "Type G · 230V 50Hz",
    emergency: { unified: "999", police: "999", ambulance: "999", fire: "999" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink nationwide; ask for tap water freely.",
    tipping: "10–12.5% if no optional service charge is added; no tip at pubs.",
    drivingSide: "left",
    transitNote: "Tap a contactless card or Apple/Google Pay on London Tube, buses, and TfL rail.",
    phrases: [
      { meaning: "Hello", local: "Hello" },
      { meaning: "Thank you", local: "Thank you" },
      { meaning: "Excuse me / Sorry", local: "Excuse me / Sorry" },
      { meaning: "Where is the station?", local: "Where is the station?" },
      { meaning: "Check / bill please", local: "Could we have the bill, please?" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: [
      "london",
      "edinburgh",
      "manchester",
      "glasgow",
      "liverpool",
      "oxford",
      "cambridge",
      "york",
      "cardiff",
      "belfast",
      "bristol",
      "brighton",
      "lhr",
      "lgw",
      "stn",
      "man",
      "edi",
    ],
    bounds: [49.91, -8.65, 60.86, 1.77],
  },
  {
    code: "IE",
    name: "Ireland",
    currency: "EUR (€)",
    plugs: "Type G · 230V 50Hz",
    emergency: { unified: "112", police: "999", ambulance: "999", fire: "999" },
    tapWater: "safe",
    tapWaterNote: "Safe nationwide except where local boil notices are posted.",
    tipping: "10% for table service if not already included; no tip at pub bar.",
    drivingSide: "left",
    transitNote: "Use a Leap Card on Dublin Bus, Luas, and DART; buses often take coins too.",
    phrases: [
      { meaning: "Hello", local: "Hello / Dia dhuit", phonetic: "dee-ah ghwit" },
      {
        meaning: "Thank you",
        local: "Thank you / Go raibh maith agat",
        phonetic: "guh rev mah ah-gut",
      },
      { meaning: "Excuse me / Sorry", local: "Excuse me" },
      { meaning: "Where is the station?", local: "Where is the station?" },
      { meaning: "Check / bill please", local: "The bill, please" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: ["dublin", "galway", "killarney", "limerick", "kilkenny", "dub"],
    bounds: [51.42, -10.48, 55.38, -6.0],
  },
  {
    code: "IT",
    name: "Italy",
    currency: "EUR (€)",
    plugs: "Type C / F / L · 230V 50Hz",
    emergency: { unified: "112", police: "113", ambulance: "118", fire: "115" },
    tapWater: "safe",
    tapWaterNote: "Safe nationwide; street fountains (nasoni) are great for refills.",
    tipping: "Coperto is on the bill; leave small coins or 5–10% only for great service.",
    drivingSide: "right",
    transitNote:
      "Contactless tap works on Rome/Milan metros; validate paper rail tickets before boarding.",
    phrases: [
      { meaning: "Hello", local: "Ciao / Buongiorno", phonetic: "chow / bwohn-johr-noh" },
      { meaning: "Thank you", local: "Grazie", phonetic: "grah-tsyeh" },
      { meaning: "Excuse me / Sorry", local: "Mi scusi", phonetic: "mee skoo-zee" },
      {
        meaning: "Where is the station?",
        local: "Dov'e la stazione?",
        phonetic: "doh-veh lah stah-tsyoh-neh",
      },
      { meaning: "Check / bill please", local: "Il conto, per favore", phonetic: "eel kohn-toh" },
      {
        meaning: "Help / I need a doctor",
        local: "Aiuto! Ho bisogno di un medico.",
        phonetic: "ah-yoo-toh / oh bee-zohn-yoh dee oon meh-dee-koh",
      },
    ],
    cities: [
      "rome",
      "roma",
      "florence",
      "firenze",
      "venice",
      "venezia",
      "milan",
      "milano",
      "naples",
      "napoli",
      "bologna",
      "turin",
      "verona",
      "palermo",
      "amalfi",
      "sorrento",
      "cinque terre",
      "pisa",
      "siena",
      "como",
      "bari",
      "fco",
      "mxp",
      "vce",
      "nap",
    ],
    bounds: [36.65, 6.63, 47.09, 18.52],
  },
  {
    code: "ES",
    name: "Spain",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "091", ambulance: "061", fire: "080" },
    tapWater: "safe",
    tapWaterNote: "Safe nationwide; bottled is popular on some islands for taste.",
    tipping: "Not expected; round up or leave 5–10% for full restaurant meals.",
    drivingSide: "right",
    transitNote: "Contactless tap on Madrid/Barcelona buses and multi-ride metro cards.",
    phrases: [
      { meaning: "Hello", local: "Hola", phonetic: "oh-lah" },
      { meaning: "Thank you", local: "Gracias", phonetic: "grah-syahs" },
      { meaning: "Excuse me / Sorry", local: "Disculpe / Perdon", phonetic: "dees-kool-peh" },
      {
        meaning: "Where is the station?",
        local: "Donde esta la estacion?",
        phonetic: "dohn-deh ehs-tah lah ehs-tah-syohn",
      },
      { meaning: "Check / bill please", local: "La cuenta, por favor", phonetic: "lah kwehn-tah" },
      {
        meaning: "Help / I need a doctor",
        local: "Ayuda! Necesito un medico.",
        phonetic: "ah-yoo-dah / neh-seh-see-toh oon meh-dee-koh",
      },
    ],
    cities: [
      "madrid",
      "barcelona",
      "seville",
      "sevilla",
      "granada",
      "valencia",
      "malaga",
      "bilbao",
      "san sebastian",
      "cordoba",
      "palma",
      "mallorca",
      "ibiza",
      "tenerife",
      "toledo",
      "mad",
      "bcn",
      "agp",
    ],
    bounds: [36.0, -9.3, 43.79, 4.33],
  },
  {
    code: "PT",
    name: "Portugal",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink across mainland Portugal and the islands.",
    tipping: "Round up at cafes; 5–10% for good sit-down restaurant service.",
    drivingSide: "right",
    transitNote: "Navegante (Lisbon) and Andante (Porto) cards work across metro, tram, and bus.",
    phrases: [
      { meaning: "Hello", local: "Ola", phonetic: "oh-lah" },
      { meaning: "Thank you", local: "Obrigado / Obrigada", phonetic: "oh-bree-gah-doo" },
      { meaning: "Excuse me / Sorry", local: "Desculpe", phonetic: "desh-kool-peh" },
      {
        meaning: "Where is the station?",
        local: "Onde fica a estacao?",
        phonetic: "ohn-deh fee-kah ah esh-tah-sow",
      },
      { meaning: "Check / bill please", local: "A conta, por favor", phonetic: "ah kohn-tah" },
      {
        meaning: "Help / I need a doctor",
        local: "Socorro! Preciso de um medico.",
        phonetic: "soh-koh-rroo / preh-see-zoo deh oom meh-dee-koo",
      },
    ],
    cities: [
      "lisbon",
      "lisboa",
      "porto",
      "sintra",
      "faro",
      "lagos",
      "coimbra",
      "madeira",
      "funchal",
      "azores",
      "evora",
      "lis",
      "opo",
    ],
    bounds: [36.96, -9.5, 42.15, -6.19],
  },
  {
    code: "CH",
    name: "Switzerland",
    currency: "CHF (Fr.)",
    plugs: "Type C / J · 230V 50Hz",
    emergency: { unified: "112", police: "117", ambulance: "144", fire: "118" },
    tapWater: "safe",
    tapWaterNote: "Safe everywhere; public fountains are drinking water unless marked.",
    tipping: "Service included; rounding up to the nearest franc or 5% is plenty.",
    drivingSide: "right",
    transitNote: "SBB Mobile app covers trains, trams, buses, and lake boats seamlessly.",
    phrases: [
      { meaning: "Hello", local: "Gruezi / Bonjour", phonetic: "grew-et-see" },
      { meaning: "Thank you", local: "Danke / Merci", phonetic: "dahn-kuh" },
      { meaning: "Excuse me / Sorry", local: "Entschuldigung", phonetic: "ent-shool-dee-goong" },
      {
        meaning: "Where is the station?",
        local: "Wo ist der Bahnhof?",
        phonetic: "voh ist dair bahn-hohf",
      },
      { meaning: "Check / bill please", local: "Die Rechnung, bitte", phonetic: "dee rekh-noong" },
      {
        meaning: "Help / I need a doctor",
        local: "Hilfe! Ich brauche einen Arzt.",
        phonetic: "hil-fuh / ikh brow-khuh eye-nen ahrtst",
      },
    ],
    cities: [
      "zurich",
      "geneva",
      "geneve",
      "basel",
      "bern",
      "lucerne",
      "luzern",
      "interlaken",
      "zermatt",
      "lausanne",
      "lugano",
      "grindelwald",
      "zrh",
      "gva",
    ],
    bounds: [45.82, 5.96, 47.81, 10.49],
  },
  {
    code: "NL",
    name: "Netherlands",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Very high quality tap water across the entire country.",
    tipping: "Not required; round up or leave 5–10% for great service.",
    drivingSide: "right",
    transitNote: "OVpay lets you tap a contactless card in and out on trains, trams, and metro.",
    phrases: [
      { meaning: "Hello", local: "Hallo", phonetic: "hah-loh" },
      { meaning: "Thank you", local: "Dank je wel", phonetic: "dahnk yuh vehl" },
      { meaning: "Excuse me / Sorry", local: "Pardon / Sorry", phonetic: "pahr-dohn" },
      {
        meaning: "Where is the station?",
        local: "Waar is het station?",
        phonetic: "vahr is het stah-shohn",
      },
      {
        meaning: "Check / bill please",
        local: "De rekening, alstublieft",
        phonetic: "duh ray-keh-ning",
      },
      {
        meaning: "Help / I need a doctor",
        local: "Help! Ik heb een dokter nodig.",
        phonetic: "help / ik heb uhn dok-tur noh-dikh",
      },
    ],
    cities: [
      "amsterdam",
      "rotterdam",
      "utrecht",
      "the hague",
      "den haag",
      "delft",
      "haarlem",
      "eindhoven",
      "maastricht",
      "leiden",
      "ams",
    ],
    bounds: [50.75, 3.36, 53.56, 7.23],
  },
  {
    code: "BE",
    name: "Belgium",
    currency: "EUR (€)",
    plugs: "Type C / E · 230V 50Hz",
    emergency: { unified: "112", police: "101", ambulance: "100", fire: "100" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink nationwide; restaurants rarely serve free tap water.",
    tipping: "Service included; rounding up or small change is appreciated.",
    drivingSide: "right",
    transitNote: "Tap a contactless card on Brussels STIB metro/tram; SNCB app for rail.",
    phrases: [
      { meaning: "Hello", local: "Bonjour / Hallo", phonetic: "bohn-zhoor" },
      { meaning: "Thank you", local: "Merci / Dank u", phonetic: "mehr-see" },
      { meaning: "Excuse me / Sorry", local: "Pardon / Excusez-moi", phonetic: "pahr-dohn" },
      {
        meaning: "Where is the station?",
        local: "Ou est la gare ?",
        phonetic: "oo eh lah gahr",
      },
      {
        meaning: "Check / bill please",
        local: "L'addition / De rekening",
        phonetic: "lah-dee-syohn",
      },
      {
        meaning: "Help / I need a doctor",
        local: "A l'aide ! J'ai besoin d'un medecin.",
        phonetic: "ah lehd",
      },
    ],
    cities: [
      "brussels",
      "bruxelles",
      "bruges",
      "brugge",
      "ghent",
      "gent",
      "antwerp",
      "leuven",
      "bru",
    ],
    bounds: [49.5, 2.55, 51.51, 6.41],
  },
  {
    code: "CZ",
    name: "Czechia",
    currency: "CZK (Kč)",
    plugs: "Type C / E · 230V 50Hz",
    emergency: { unified: "112", police: "158", ambulance: "155", fire: "150" },
    tapWater: "safe",
    tapWaterNote: "Safe across Prague and regional towns.",
    tipping: "Round up or add about 10% directly when paying the server.",
    drivingSide: "right",
    transitNote: "PID Litacka app or contactless kiosks in Prague; validate paper tickets once.",
    phrases: [
      { meaning: "Hello", local: "Dobry den", phonetic: "doh-bree den" },
      { meaning: "Thank you", local: "Dekuji", phonetic: "dyeh-koo-yee" },
      { meaning: "Excuse me / Sorry", local: "Prominte", phonetic: "proh-meen-teh" },
      {
        meaning: "Where is the station?",
        local: "Kde je nadrazi?",
        phonetic: "gdeh yeh nah-drah-zhee",
      },
      { meaning: "Check / bill please", local: "Ucet, prosim", phonetic: "oo-chet proh-seem" },
      {
        meaning: "Help / I need a doctor",
        local: "Pomoc! Potrebuji lekare.",
        phonetic: "poh-mohts / poh-treh-boo-yee leh-kah-rzheh",
      },
    ],
    cities: ["prague", "praha", "brno", "cesky krumlov", "karlovy vary", "olomouc", "prg"],
    bounds: [48.55, 12.09, 51.06, 18.86],
  },
  {
    code: "PL",
    name: "Poland",
    currency: "PLN (zł)",
    plugs: "Type C / E · 230V 50Hz",
    emergency: { unified: "112", police: "997", ambulance: "999", fire: "998" },
    tapWater: "safe",
    tapWaterNote: "Safe in major cities such as Warsaw, Krakow, and Gdansk.",
    tipping: "About 10% for good table service; hand directly rather than leaving alone.",
    drivingSide: "right",
    transitNote: "Jakdojade app buys tram, bus, and metro tickets easily; validate paper tickets.",
    phrases: [
      { meaning: "Hello", local: "Dzien dobry", phonetic: "jen doh-brih" },
      { meaning: "Thank you", local: "Dziekuje", phonetic: "jen-koo-yeh" },
      { meaning: "Excuse me / Sorry", local: "Przepraszam", phonetic: "psheh-prah-shahm" },
      {
        meaning: "Where is the station?",
        local: "Gdzie jest dworzec?",
        phonetic: "gjeh yest dvoh-zhets",
      },
      {
        meaning: "Check / bill please",
        local: "Poprosze rachunek",
        phonetic: "poh-proh-sheh rah-khoo-nek",
      },
      {
        meaning: "Help / I need a doctor",
        local: "Pomocy! Potrzebuje lekarza.",
        phonetic: "poh-moh-tsih / poh-tsheh-boo-yeh leh-kah-zhah",
      },
    ],
    cities: [
      "warsaw",
      "warszawa",
      "krakow",
      "gdansk",
      "wroclaw",
      "poznan",
      "zakopane",
      "waw",
      "krk",
    ],
    bounds: [49.0, 14.12, 54.84, 24.15],
  },
  {
    code: "GR",
    name: "Greece",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "100", ambulance: "166", fire: "199" },
    tapWater: "caution",
    tapWaterNote: "Safe on mainland cities like Athens; use bottled water on smaller islands.",
    tipping: "Round up at tavernas or leave 5–10% in cash.",
    drivingSide: "right",
    transitNote: "Contactless tap on Athens metro/buses or reloadable Ath.ena ticket.",
    phrases: [
      { meaning: "Hello", local: "Γεια σας", phonetic: "yah sahs" },
      { meaning: "Thank you", local: "Ευχαριστώ", phonetic: "ef-khah-ree-stoh" },
      { meaning: "Excuse me / Sorry", local: "Συγγνώμη", phonetic: "see-ghnoh-mee" },
      {
        meaning: "Where is the station?",
        local: "Πού είναι ο σταθμός;",
        phonetic: "poo ee-neh oh stahth-mohs",
      },
      {
        meaning: "Check / bill please",
        local: "Τον λογαριασμό, παρακαλώ",
        phonetic: "tohn loh-gah-ree-ahz-moh",
      },
      {
        meaning: "Help / I need a doctor",
        local: "Βοήθεια! Χρειάζομαι γιατρό.",
        phonetic: "voh-ee-thee-ah / khree-ah-zoh-meh yah-troh",
      },
    ],
    cities: [
      "athens",
      "thessaloniki",
      "santorini",
      "mykonos",
      "crete",
      "chania",
      "heraklion",
      "rhodes",
      "corfu",
      "paros",
      "naxos",
      "meteora",
      "ath",
    ],
    bounds: [34.8, 19.37, 41.75, 28.25],
  },
  {
    code: "HR",
    name: "Croatia",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "192", ambulance: "194", fire: "193" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink nationwide, including coastal towns.",
    tipping: "Around 10% for good restaurant service; cash preferred.",
    drivingSide: "right",
    transitNote: "ZET app/tickets in Zagreb; Jadrolinija app for coastal ferries.",
    phrases: [
      { meaning: "Hello", local: "Bok / Dobar dan", phonetic: "bohk / doh-bahr dahn" },
      { meaning: "Thank you", local: "Hvala", phonetic: "hvah-lah" },
      { meaning: "Excuse me / Sorry", local: "Oprostite", phonetic: "oh-prohs-tee-teh" },
      {
        meaning: "Where is the station?",
        local: "Gdje je kolodvor?",
        phonetic: "gdyeh yeh koh-lohd-vohr",
      },
      { meaning: "Check / bill please", local: "Racun, molim", phonetic: "rah-choon moh-leem" },
      {
        meaning: "Help / I need a doctor",
        local: "Upomoc! Trebam lijecnika.",
        phonetic: "oo-poh-mohts / treh-bahm lyehch-nee-kah",
      },
    ],
    cities: [
      "zagreb",
      "dubrovnik",
      "zadar",
      "rovinj",
      "pula",
      "hvar",
      "korcula",
      "zag",
      "dbv",
      "spu",
    ],
    bounds: [42.39, 13.49, 46.55, 19.45],
  },
  {
    code: "SI",
    name: "Slovenia",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "113", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Excellent tap water across cities and mountain areas.",
    tipping: "Optional; round up or leave 5–10% for good service.",
    drivingSide: "right",
    transitNote: "Urbana card or contactless tap on Ljubljana buses; highway e-vignette for cars.",
    phrases: [
      { meaning: "Hello", local: "Zivjo / Dober dan", phonetic: "zheev-yoh" },
      { meaning: "Thank you", local: "Hvala", phonetic: "hvah-lah" },
      { meaning: "Excuse me / Sorry", local: "Oprostite", phonetic: "oh-prohs-tee-teh" },
      {
        meaning: "Where is the station?",
        local: "Kje je postaja?",
        phonetic: "kyeh yeh poh-stah-yah",
      },
      { meaning: "Check / bill please", local: "Racun, prosim", phonetic: "rah-choon proh-seem" },
      {
        meaning: "Help / I need a doctor",
        local: "Na pomoc! Potrebujem zdravnika.",
        phonetic: "nah poh-mohch / poh-treh-boo-yem zdrahv-nee-kah",
      },
    ],
    cities: ["ljubljana", "bled", "piran", "maribor", "bohinj", "koper", "lju"],
    bounds: [45.42, 13.38, 46.88, 16.61],
  },
  {
    code: "SK",
    name: "Slovakia",
    currency: "EUR (€)",
    plugs: "Type C / E · 230V 50Hz",
    emergency: { unified: "112", police: "158", ambulance: "155", fire: "150" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink across Bratislava and mountain towns.",
    tipping: "Round up or leave 5–10% for good table service.",
    drivingSide: "right",
    transitNote: "IDS BK app or tap contactless inside Bratislava trams and buses.",
    phrases: [
      { meaning: "Hello", local: "Dobry den", phonetic: "doh-bree den" },
      { meaning: "Thank you", local: "Dakujem", phonetic: "dyah-koo-yem" },
      { meaning: "Excuse me / Sorry", local: "Prepac / Prepacte", phonetic: "preh-pahch" },
      {
        meaning: "Where is the station?",
        local: "Kde je stanica?",
        phonetic: "gdeh yeh stah-nee-tsah",
      },
      { meaning: "Check / bill please", local: "Ucet, prosim", phonetic: "oo-chet proh-seem" },
      {
        meaning: "Help / I need a doctor",
        local: "Pomoc! Potrebujem lekara.",
        phonetic: "poh-mohts / poh-treh-boo-yem leh-kah-rah",
      },
    ],
    cities: ["bratislava", "kosice", "poprad", "high tatras", "bts"],
    bounds: [47.73, 16.83, 49.61, 22.57],
  },
  {
    code: "RO",
    name: "Romania",
    currency: "RON (lei)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "caution",
    tapWaterNote: "Drinkable in some cities, though many travelers prefer bottled water.",
    tipping: "About 10% at restaurants when satisfied with service.",
    drivingSide: "right",
    transitNote: "Tap a contactless bank card directly at Bucharest metro gates and STB buses.",
    phrases: [
      { meaning: "Hello", local: "Buna ziua", phonetic: "boo-nah zee-wah" },
      { meaning: "Thank you", local: "Multumesc", phonetic: "mool-tsoo-mesk" },
      { meaning: "Excuse me / Sorry", local: "Scuzati-ma", phonetic: "skoo-zah-tsee-mah" },
      {
        meaning: "Where is the station?",
        local: "Unde este gara?",
        phonetic: "oon-deh ehs-teh gah-rah",
      },
      { meaning: "Check / bill please", local: "Nota, va rog", phonetic: "noh-tah vah rohg" },
      {
        meaning: "Help / I need a doctor",
        local: "Ajutor! Am nevoie de un doctor.",
        phonetic: "ah-zhoo-tohr / ahm neh-voy-eh deh oon dok-tohr",
      },
    ],
    cities: ["bucharest", "bucuresti", "brasov", "cluj", "sibiu", "timisoara", "sighisoara", "otp"],
    bounds: [43.62, 20.26, 48.27, 29.71],
  },
  {
    code: "IS",
    name: "Iceland",
    currency: "ISK (kr)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Pure cold tap water everywhere; hot water may smell mildly of sulfur.",
    tipping: "No tipping; service is included in prices.",
    drivingSide: "right",
    transitNote: "Klappid app for Reykjavik buses; check road.is and vedur.is before driving.",
    phrases: [
      { meaning: "Hello", local: "Hallo / Godan daginn", phonetic: "hah-loh" },
      { meaning: "Thank you", local: "Takk", phonetic: "tahk" },
      { meaning: "Excuse me / Sorry", local: "Afsakid", phonetic: "ahf-sah-kith" },
      {
        meaning: "Where is the station?",
        local: "Hvar er stodinn?",
        phonetic: "kvahr ehr stuh-thin",
      },
      { meaning: "Check / bill please", local: "Reikninginn, takk", phonetic: "rayk-ning-in tahk" },
      {
        meaning: "Help / I need a doctor",
        local: "Hjalp! Eg tharf laekni.",
        phonetic: "hyowlp / yehg thahrf layk-nee",
      },
    ],
    cities: ["reykjavik", "akureyri", "vik", "keflavik", "kef"],
    bounds: [63.39, -24.53, 66.54, -13.5],
  },
  {
    code: "NO",
    name: "Norway",
    currency: "NOK (kr)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "113", fire: "110" },
    tapWater: "safe",
    tapWaterNote: "Safe and fresh tap water throughout Norway.",
    tipping: "Not expected; round up or 5–10% only for great table service.",
    drivingSide: "right",
    transitNote: "Ruter app (Oslo) and Entur app cover trains, ferries, and buses countrywide.",
    phrases: [
      { meaning: "Hello", local: "Hei", phonetic: "hay" },
      { meaning: "Thank you", local: "Takk", phonetic: "tahk" },
      { meaning: "Excuse me / Sorry", local: "Unnskyld", phonetic: "oon-shill" },
      {
        meaning: "Where is the station?",
        local: "Hvor er stasjonen?",
        phonetic: "voor ahr stah-shoh-nen",
      },
      { meaning: "Check / bill please", local: "Regningen, takk", phonetic: "ray-ning-en tahk" },
      {
        meaning: "Help / I need a doctor",
        local: "Hjelp! Jeg trenger en lege.",
        phonetic: "yelp / yay treng-ehr en leh-geh",
      },
    ],
    cities: ["oslo", "bergen", "tromso", "stavanger", "trondheim", "flam", "lofoten", "osl"],
    bounds: [57.96, 4.5, 71.19, 31.17],
  },
  {
    code: "SE",
    name: "Sweden",
    currency: "SEK (kr)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Safe and clean everywhere; nearly cashless country.",
    tipping: "Optional; round up or add 5–10% for attentive dinner service.",
    drivingSide: "right",
    transitNote: "Tap a contactless card directly on Stockholm SL gates; SJ app for rail.",
    phrases: [
      { meaning: "Hello", local: "Hej", phonetic: "hay" },
      { meaning: "Thank you", local: "Tack", phonetic: "tahk" },
      { meaning: "Excuse me / Sorry", local: "Ursakta", phonetic: "oor-shek-tah" },
      {
        meaning: "Where is the station?",
        local: "Var ar stationen?",
        phonetic: "vahr air stah-shoh-nen",
      },
      { meaning: "Check / bill please", local: "Notan, tack", phonetic: "noh-tahn tahk" },
      {
        meaning: "Help / I need a doctor",
        local: "Hjalp! Jag behover en lakare.",
        phonetic: "yelp / yah beh-huh-ver en lay-kah-reh",
      },
    ],
    cities: ["stockholm", "gothenburg", "goteborg", "malmo", "uppsala", "kiruna", "arn"],
    bounds: [55.34, 10.96, 69.06, 24.17],
  },
  {
    code: "DK",
    name: "Denmark",
    currency: "DKK (kr)",
    plugs: "Type C / E / F / K · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Safe and great-tasting tap water everywhere.",
    tipping: "Service is included; tipping is not expected.",
    drivingSide: "right",
    transitNote: "DOT Tickets app covers Copenhagen metro, S-train, buses, and harbor ferries.",
    phrases: [
      { meaning: "Hello", local: "Hej", phonetic: "hi" },
      { meaning: "Thank you", local: "Tak", phonetic: "tahk" },
      { meaning: "Excuse me / Sorry", local: "Undskyld", phonetic: "oon-skool" },
      {
        meaning: "Where is the station?",
        local: "Hvor er stationen?",
        phonetic: "vor ehr stah-shoh-nen",
      },
      { meaning: "Check / bill please", local: "Regningen, tak", phonetic: "rye-ning-en tahk" },
      {
        meaning: "Help / I need a doctor",
        local: "Hjaelp! Jeg har brug for en laege.",
        phonetic: "yelp / yi hahr broo for en leh-geh",
      },
    ],
    cities: ["copenhagen", "kobenhavn", "aarhus", "odense", "billund", "cph"],
    bounds: [54.56, 8.07, 57.75, 15.19],
  },
  {
    code: "FI",
    name: "Finland",
    currency: "EUR (€)",
    plugs: "Type C / F · 230V 50Hz",
    emergency: { unified: "112", police: "112", ambulance: "112", fire: "112" },
    tapWater: "safe",
    tapWaterNote: "Among the cleanest tap water in the world.",
    tipping: "Not expected; service is included in prices.",
    drivingSide: "right",
    transitNote: "HSL app covers Helsinki trams, metro, buses, and Suomenlinna ferry.",
    phrases: [
      { meaning: "Hello", local: "Hei / Moi", phonetic: "hay / moy" },
      { meaning: "Thank you", local: "Kiitos", phonetic: "kee-tohs" },
      { meaning: "Excuse me / Sorry", local: "Anteeksi", phonetic: "ahn-tehk-see" },
      {
        meaning: "Where is the station?",
        local: "Missa asema on?",
        phonetic: "mees-sah ah-seh-mah ohn",
      },
      { meaning: "Check / bill please", local: "Lasku, kiitos", phonetic: "lahs-koo kee-tohs" },
      {
        meaning: "Help / I need a doctor",
        local: "Apua! Tarvitsen laakaria.",
        phonetic: "ah-poo-ah / tahr-veet-sen lah-kah-ree-ah",
      },
    ],
    cities: ["helsinki", "turku", "tampere", "rovaniemi", "lapland", "hel"],
    bounds: [59.81, 20.55, 70.09, 31.59],
  },

  // Americas
  {
    code: "US",
    name: "United States",
    currency: "USD ($)",
    plugs: "Type A / B · 120V 60Hz",
    emergency: { unified: "911", police: "911", ambulance: "911", fire: "911" },
    tapWater: "safe",
    tapWaterNote: "Safe across cities and national parks; restaurants serve free ice water.",
    tipping: "Customary: 18–20% at restaurants, $1–2 per bar drink, 15–20% for taxis.",
    drivingSide: "right",
    transitNote: "Contactless OMNY in NYC; regional cards or apps elsewhere.",
    phrases: [
      { meaning: "Hello", local: "Hello / Hi" },
      { meaning: "Thank you", local: "Thank you" },
      { meaning: "Excuse me / Sorry", local: "Excuse me" },
      { meaning: "Where is the station?", local: "Where is the station?" },
      { meaning: "Check / bill please", local: "Could I get the check, please?" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: [
      "new york",
      "nyc",
      "manhattan",
      "brooklyn",
      "san francisco",
      "los angeles",
      "chicago",
      "boston",
      "seattle",
      "miami",
      "austin",
      "washington dc",
      "denver",
      "las vegas",
      "new orleans",
      "honolulu",
      "maui",
      "philadelphia",
      "atlanta",
      "portland",
      "san diego",
      "jfk",
      "ewr",
      "lga",
      "bos",
      "phl",
      "iad",
      "dca",
      "ord",
      "atl",
      "mia",
      "iah",
      "dfw",
      "den",
      "sfo",
      "lax",
      "sea",
    ],
    bounds: [24.52, -124.77, 49.38, -66.95],
  },
  {
    code: "CA",
    name: "Canada",
    currency: "CAD (CA$)",
    plugs: "Type A / B · 120V 60Hz",
    emergency: { unified: "911", police: "911", ambulance: "911", fire: "911" },
    tapWater: "safe",
    tapWaterNote: "Safe to drink across Canadian cities and towns.",
    tipping: "15–20% for table service and taxis.",
    drivingSide: "right",
    transitNote: "Contactless tap on Toronto TTC/UP Express and Vancouver TransLink.",
    phrases: [
      { meaning: "Hello", local: "Hello / Bonjour" },
      { meaning: "Thank you", local: "Thank you / Merci" },
      { meaning: "Excuse me / Sorry", local: "Excuse me / Sorry" },
      { meaning: "Where is the station?", local: "Where is the station?" },
      { meaning: "Check / bill please", local: "The bill, please" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: [
      "toronto",
      "vancouver",
      "montreal",
      "quebec city",
      "calgary",
      "ottawa",
      "banff",
      "whistler",
      "victoria",
      "halifax",
      "yyz",
      "yvr",
      "yul",
    ],
    bounds: [41.68, -141.0, 70.0, -52.62],
  },
  {
    code: "MX",
    name: "Mexico",
    currency: "MXN ($)",
    plugs: "Type A / B · 127V 60Hz",
    emergency: { unified: "911", police: "911", ambulance: "911", fire: "911" },
    tapWater: "avoid",
    tapWaterNote:
      "Drink bottled or purified water (agua purificada); ice in tourist spots is purified.",
    tipping: "10–15% in restaurants; small coins for hotel staff and guides.",
    drivingSide: "right",
    transitNote: "Metrocard/contactless on CDMX Metrobus; Uber or official site taxis.",
    phrases: [
      { meaning: "Hello", local: "Hola", phonetic: "oh-lah" },
      { meaning: "Thank you", local: "Gracias", phonetic: "grah-syahs" },
      { meaning: "Excuse me / Sorry", local: "Disculpe / Con permiso", phonetic: "dees-kool-peh" },
      {
        meaning: "Where is the station?",
        local: "Donde esta la estacion?",
        phonetic: "dohn-deh ehs-tah lah ehs-tah-syohn",
      },
      { meaning: "Check / bill please", local: "La cuenta, por favor", phonetic: "lah kwehn-tah" },
      {
        meaning: "Help / I need a doctor",
        local: "Ayuda! Necesito un medico.",
        phonetic: "ah-yoo-dah / neh-seh-see-toh oon meh-dee-koh",
      },
    ],
    cities: [
      "mexico city",
      "cdmx",
      "cancun",
      "oaxaca",
      "guadalajara",
      "tulum",
      "playa del carmen",
      "merida",
      "puerto vallarta",
      "cabo",
      "mex",
      "cun",
    ],
    bounds: [14.53, -118.4, 32.72, -86.71],
  },
  {
    code: "BR",
    name: "Brazil",
    currency: "BRL (R$)",
    plugs: "Type N / C · 127/220V 60Hz",
    emergency: { police: "190", ambulance: "192", fire: "193" },
    tapWater: "avoid",
    tapWaterNote: "Use filtered or bottled water; check voltage before plugging in.",
    tipping: "10% service charge is commonly included on restaurant bills.",
    drivingSide: "right",
    transitNote: "Tap contactless on Rio Metro; use Uber or 99 app for city rides.",
    phrases: [
      { meaning: "Hello", local: "Oi / Ola", phonetic: "oy / oh-lah" },
      { meaning: "Thank you", local: "Obrigado / Obrigada", phonetic: "oh-bree-gah-doo" },
      {
        meaning: "Excuse me / Sorry",
        local: "Com licenca / Desculpa",
        phonetic: "kohn lee-sen-sah",
      },
      {
        meaning: "Where is the station?",
        local: "Onde fica a estacao?",
        phonetic: "ohn-jee fee-kah ah es-tah-sow",
      },
      { meaning: "Check / bill please", local: "A conta, por favor", phonetic: "ah kohn-tah" },
      {
        meaning: "Help / I need a doctor",
        local: "Socorro! Preciso de um medico.",
        phonetic: "soh-koh-hoh / preh-see-zoo jee oom meh-jee-koo",
      },
    ],
    cities: [
      "rio de janeiro",
      "sao paulo",
      "salvador",
      "florianopolis",
      "iguazu",
      "foz do iguacu",
      "recife",
      "brasilia",
      "gru",
      "gig",
    ],
    bounds: [-33.75, -73.98, 5.27, -34.79],
  },
  {
    code: "AR",
    name: "Argentina",
    currency: "ARS ($)",
    plugs: "Type C / I · 220V 50Hz",
    emergency: { unified: "911", police: "101", ambulance: "107", fire: "100" },
    tapWater: "safe",
    tapWaterNote: "Safe in Buenos Aires and Patagonia; bottled preferred in some rural areas.",
    tipping: "About 10% in restaurants, traditionally paid in cash.",
    drivingSide: "right",
    transitNote: "SUBE card or contactless on Buenos Aires Subte and buses.",
    phrases: [
      { meaning: "Hello", local: "Hola", phonetic: "oh-lah" },
      { meaning: "Thank you", local: "Gracias", phonetic: "grah-syahs" },
      { meaning: "Excuse me / Sorry", local: "Disculpe / Perdon", phonetic: "dees-kool-peh" },
      {
        meaning: "Where is the station?",
        local: "Donde esta la estacion?",
        phonetic: "dohn-deh ehs-tah lah ehs-tah-syohn",
      },
      { meaning: "Check / bill please", local: "La cuenta, por favor", phonetic: "lah kwehn-tah" },
      {
        meaning: "Help / I need a doctor",
        local: "Ayuda! Necesito un medico.",
        phonetic: "ah-yoo-dah / neh-seh-see-toh oon meh-dee-koh",
      },
    ],
    cities: [
      "buenos aires",
      "mendoza",
      "bariloche",
      "ushuaia",
      "el calafate",
      "salta",
      "cordoba",
      "eze",
      "aep",
    ],
    bounds: [-55.06, -73.56, -21.78, -53.64],
  },
  {
    code: "PE",
    name: "Peru",
    currency: "PEN (S/)",
    plugs: "Type A / B / C · 220V 60Hz",
    emergency: { police: "105", ambulance: "106", fire: "116" },
    tapWater: "avoid",
    tapWaterNote:
      "Drink bottled or boiled water everywhere, including brushing teeth in remote spots.",
    tipping: "About 10% at mid/upscale restaurants; small cash tips for guides.",
    drivingSide: "right",
    transitNote: "Use Uber/Cabify in Lima; pre-book PeruRail/Inca Rail for Machu Picchu.",
    phrases: [
      { meaning: "Hello", local: "Hola", phonetic: "oh-lah" },
      { meaning: "Thank you", local: "Gracias", phonetic: "grah-syahs" },
      { meaning: "Excuse me / Sorry", local: "Disculpe", phonetic: "dees-kool-peh" },
      {
        meaning: "Where is the station?",
        local: "Donde esta la estacion?",
        phonetic: "dohn-deh ehs-tah lah ehs-tah-syohn",
      },
      { meaning: "Check / bill please", local: "La cuenta, por favor", phonetic: "lah kwehn-tah" },
      {
        meaning: "Help / I need a doctor",
        local: "Ayuda! Necesito un medico.",
        phonetic: "ah-yoo-dah / neh-seh-see-toh oon meh-dee-koh",
      },
    ],
    cities: ["lima", "cusco", "cuzco", "machu picchu", "arequipa", "ollantaytambo", "puno", "lim"],
    bounds: [-18.35, -81.33, -0.04, -68.65],
  },

  // Middle East & Africa
  {
    code: "AE",
    name: "United Arab Emirates",
    currency: "AED (د.إ)",
    plugs: "Type G · 220–230V 50Hz",
    emergency: { police: "999", ambulance: "998", fire: "997" },
    tapWater: "caution",
    tapWaterNote: "Desalinated water is safe to brush with; most drink filtered or bottled.",
    tipping: "10–15% if no service charge is printed; round up taxi fares.",
    drivingSide: "right",
    transitNote: "Use a Nol card on Dubai Metro, tram, and buses; Careem/Uber for taxis.",
    phrases: [
      { meaning: "Hello", local: "مرحبا", phonetic: "marhaba" },
      { meaning: "Thank you", local: "شكرا", phonetic: "shukran" },
      { meaning: "Excuse me / Sorry", local: "عفوا", phonetic: "afwan" },
      { meaning: "Where is the station?", local: "أين المحطة؟", phonetic: "ayn al-mahatta" },
      { meaning: "Check / bill please", local: "الحساب من فضلك", phonetic: "al-hisab min fadlak" },
      {
        meaning: "Help / I need a doctor",
        local: "النجدة! أحتاج إلى طبيب.",
        phonetic: "al-najda / ahtaj ila tabib",
      },
    ],
    cities: ["dubai", "abu dhabi", "sharjah", "dxb", "auh"],
    bounds: [22.63, 51.58, 26.08, 56.38],
  },
  {
    code: "MA",
    name: "Morocco",
    currency: "MAD (DH)",
    plugs: "Type C / E · 220V 50Hz",
    emergency: { police: "19", ambulance: "15", fire: "15" },
    tapWater: "avoid",
    tapWaterNote: "Drink sealed bottled water; avoid ice in small street stalls.",
    tipping: "5–10% at cafes and restaurants; small cash tips for riad staff and guides.",
    drivingSide: "right",
    transitNote: "ONCF trains connect major cities; agree petit taxi meter or fare before riding.",
    phrases: [
      { meaning: "Hello", local: "Salam", phonetic: "sah-lahm" },
      { meaning: "Thank you", local: "Shukran", phonetic: "shoo-krahn" },
      { meaning: "Excuse me / Sorry", local: "Smah li", phonetic: "smah lee" },
      {
        meaning: "Where is the station?",
        local: "Fin kayn l'gare?",
        phonetic: "feen kayn la-gahr",
      },
      { meaning: "Check / bill please", local: "L'hsab afak", phonetic: "leh-sahb ah-fahk" },
      {
        meaning: "Help / I need a doctor",
        local: "Aawnni! Bghit tbib.",
        phonetic: "ah-wen-nee / bgheet t-beeb",
      },
    ],
    cities: [
      "marrakech",
      "marrakesh",
      "casablanca",
      "fes",
      "rabat",
      "tangier",
      "chefchaouen",
      "essaouira",
      "agadir",
      "rak",
      "cmn",
    ],
    bounds: [27.67, -13.17, 35.92, -0.99],
  },
  {
    code: "EG",
    name: "Egypt",
    currency: "EGP (E£)",
    plugs: "Type C / F · 220V 50Hz",
    emergency: { police: "122", ambulance: "123", fire: "180" },
    tapWater: "avoid",
    tapWaterNote: "Always use sealed bottled water, including for brushing teeth.",
    tipping: "Baksheesh (small cash) is customary; 10% at restaurants if not included.",
    drivingSide: "right",
    transitNote: "Use Uber or Careem for transparent fares in Cairo and Alexandria.",
    phrases: [
      { meaning: "Hello", local: "مرحبا / أهلا", phonetic: "ahlan" },
      { meaning: "Thank you", local: "شكرا", phonetic: "shukran" },
      { meaning: "Excuse me / Sorry", local: "لو سمحت", phonetic: "law samaht" },
      { meaning: "Where is the station?", local: "فين المحطة؟", phonetic: "fein el-mahatta" },
      { meaning: "Check / bill please", local: "الحساب لو سمحت", phonetic: "el-hisab law samaht" },
      {
        meaning: "Help / I need a doctor",
        local: "ساعدوني! عايز دكتور.",
        phonetic: "sa'iduni / ayez doktor",
      },
    ],
    cities: ["cairo", "giza", "luxor", "aswan", "alexandria", "sharm el sheikh", "hurghada", "cai"],
    bounds: [22.0, 24.7, 31.67, 36.89],
  },
  {
    code: "ZA",
    name: "South Africa",
    currency: "ZAR (R)",
    plugs: "Type C / D / M / N · 230V 50Hz",
    emergency: { unified: "112", police: "10111", ambulance: "10177", fire: "10177" },
    tapWater: "safe",
    tapWaterNote: "Safe in major cities like Cape Town and Johannesburg; check rural advisories.",
    tipping: "10–15% at restaurants; small tip for car guards and porters.",
    drivingSide: "left",
    transitNote: "Use Uber for city hops; Gautrain connects JNB airport to Johannesburg/Pretoria.",
    phrases: [
      { meaning: "Hello", local: "Hello / Sawubona", phonetic: "sah-woo-boh-nah" },
      { meaning: "Thank you", local: "Thank you / Ngiyabonga", phonetic: "ngee-yah-bohn-gah" },
      { meaning: "Excuse me / Sorry", local: "Excuse me" },
      { meaning: "Where is the station?", local: "Where is the station?" },
      { meaning: "Check / bill please", local: "Could we get the bill, please?" },
      { meaning: "Help / I need a doctor", local: "Help! I need a doctor." },
    ],
    cities: [
      "cape town",
      "johannesburg",
      "durban",
      "pretoria",
      "stellenbosch",
      "kruger",
      "knysna",
      "cpt",
      "jnb",
    ],
    bounds: [-34.84, 16.45, -22.13, 32.89],
  },
];

// Friendly lookup aliases for ISO/name queries in findCountryGuide().
const CODE_ALIASES: Readonly<Record<string, string>> = {
  uk: "GB",
  "great britain": "GB",
  britain: "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  usa: "US",
  "united states of america": "US",
  america: "US",
  "czech republic": "CZ",
  turkiye: "TR",
  uae: "AE",
  holland: "NL",
  korea: "KR",
  "republic of korea": "KR",
  nz: "NZ",
};

// Free-text aliases used only for itinerary route detection.
const TEXT_COUNTRY_ALIASES: readonly { alias: string; code: string }[] = [
  { alias: "uk", code: "GB" },
  { alias: "united kingdom", code: "GB" },
  { alias: "great britain", code: "GB" },
  { alias: "england", code: "GB" },
  { alias: "scotland", code: "GB" },
  { alias: "wales", code: "GB" },
  { alias: "usa", code: "US" },
  { alias: "united states", code: "US" },
  { alias: "czech republic", code: "CZ" },
  { alias: "czechia", code: "CZ" },
  { alias: "turkiye", code: "TR" },
  { alias: "uae", code: "AE" },
  { alias: "holland", code: "NL" },
  { alias: "south korea", code: "KR" },
];

export const FIELD_CARD_PRESETS: readonly FieldCardPreset[] = [
  {
    id: "nut-allergy",
    label: "No peanuts or tree nuts",
    category: "allergy",
    headline: "Severe peanut and tree nut allergy",
    detail: "No peanuts, almonds, walnuts, cashews, hazelnuts, pistachios, or nut oils.",
    severity: "critical",
  },
  {
    id: "gluten-free",
    label: "Gluten-free / Celiac",
    category: "dietary",
    headline: "No gluten (Celiac safe)",
    detail: "No wheat, barley, rye, regular bread, pasta, beer, or soy sauce with wheat.",
    severity: "important",
  },
  {
    id: "vegetarian",
    label: "Vegetarian (no meat or fish)",
    category: "dietary",
    headline: "Vegetarian — no meat, poultry, or fish",
    detail: "No beef, pork, chicken, seafood, fish sauce, or meat-based broths.",
    severity: "info",
  },
  {
    id: "vegan",
    label: "Vegan (no animal products)",
    category: "dietary",
    headline: "Vegan — no animal products",
    detail: "No meat, fish, dairy, eggs, honey, or animal-derived broths.",
    severity: "info",
  },
  {
    id: "dairy-free",
    label: "Dairy / lactose free",
    category: "allergy",
    headline: "No dairy or lactose",
    detail: "No cow milk, butter, cream, cheese, yogurt, or ghee.",
    severity: "important",
  },
  {
    id: "shellfish-allergy",
    label: "Shellfish allergy",
    category: "allergy",
    headline: "Severe shellfish allergy",
    detail: "No shrimp, prawns, crab, lobster, mussels, clams, oysters, or shellfish stock.",
    severity: "critical",
  },
  {
    id: "halal",
    label: "Halal (no pork or alcohol)",
    category: "dietary",
    headline: "Halal diet — no pork or alcohol",
    detail: "No pork, lard, gelatin from pork, wine, or cooking alcohol.",
    severity: "info",
  },
  {
    id: "medical-emergency",
    label: "Emergency contact & medical info",
    category: "medical",
    headline: "Medical & emergency contact card",
    detail: "Please contact my emergency contact and call local emergency services if needed.",
    severity: "critical",
  },
];

const BADGE_BY_CATEGORY: Readonly<Record<FieldCardCategory, string>> = {
  allergy: "ALLERGY",
  dietary: "DIETARY",
  medical: "MEDICAL",
  emergency: "EMERGENCY",
};

const GUIDE_BY_CODE = new Map<string, CountryEssential>(
  COUNTRY_GUIDES.map((guide) => [guide.code.toUpperCase(), guide]),
);

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Common 3-letter words that are also IATA airport codes; matched only in UPPERCASE.
const UPPERCASE_ONLY_IATA: ReadonlySet<string> = new Set([
  "cdg",
  "ory",
  "nce",
  "fra",
  "muc",
  "ber",
  "vie",
  "szg",
  "bud",
  "beg",
  "sof",
  "ist",
  "saw",
  "syd",
  "mel",
  "bne",
  "per",
  "adl",
  "cbr",
  "akl",
  "wlg",
  "chc",
  "zqn",
  "nrt",
  "hnd",
  "kix",
  "cts",
  "fuk",
  "icn",
  "gmp",
  "tpe",
  "sin",
  "bkk",
  "hkt",
  "cnx",
  "sgn",
  "han",
  "dad",
  "cgk",
  "dps",
  "kul",
  "pen",
  "del",
  "bom",
  "blr",
  "lhr",
  "lgw",
  "stn",
  "man",
  "edi",
  "dub",
  "fco",
  "mxp",
  "vce",
  "nap",
  "mad",
  "bcn",
  "agp",
  "lis",
  "opo",
  "zrh",
  "gva",
  "ams",
  "bru",
  "prg",
  "waw",
  "krk",
  "ath",
  "zag",
  "dbv",
  "spu",
  "lju",
  "bts",
  "otp",
  "kef",
  "osl",
  "arn",
  "cph",
  "hel",
  "jfk",
  "ewr",
  "lga",
  "bos",
  "phl",
  "iad",
  "dca",
  "ord",
  "atl",
  "mia",
  "iah",
  "dfw",
  "den",
  "sfo",
  "lax",
  "sea",
  "yyz",
  "yvr",
  "yul",
  "mex",
  "cun",
  "gru",
  "gig",
  "eze",
  "aep",
  "lim",
  "dxb",
  "auh",
  "rak",
  "cmn",
  "cai",
  "cpt",
  "jnb",
]);

const TERM_TO_CODE = new Map<string, string>();
const UPPER_IATA_TO_CODE = new Map<string, string>();
const COMBINED_TEXT_PATTERN: RegExp = (() => {
  const terms: string[] = [];
  const register = (raw: string, code: string): void => {
    const term = normalizeText(raw);
    if (term === "") {
      return;
    }
    if (UPPERCASE_ONLY_IATA.has(term)) {
      UPPER_IATA_TO_CODE.set(term.toUpperCase(), code);
      return;
    }
    if (!TERM_TO_CODE.has(term)) {
      TERM_TO_CODE.set(term, code);
      terms.push(term);
    }
  };

  for (const guide of COUNTRY_GUIDES) {
    register(guide.name, guide.code);
    for (const city of guide.cities) {
      register(city, guide.code);
    }
  }
  for (const alias of TEXT_COUNTRY_ALIASES) {
    register(alias.alias, alias.code);
  }
  // Longer terms first so specific names win over shorter substrings at the same position.
  terms.sort((a, b) => b.length - a.length);
  const body = terms.map(escapeRegExp).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "gu");
})();

const UPPER_IATA_PATTERN = /(?<![\p{L}\p{N}])[A-Z]{3}(?![\p{L}\p{N}])/gu;

/**
 * Returns the full bundled list of offline country essentials.
 */
export function listAllCountryGuides(): readonly CountryEssential[] {
  return COUNTRY_GUIDES;
}

/**
 * Finds a country guide by ISO-3166 alpha-2 code, name, or common alias.
 */
export function findCountryGuide(codeOrName: string): CountryEssential | undefined {
  const normalized = normalizeText(codeOrName);
  if (normalized === "") {
    return undefined;
  }
  const upper = normalized.toUpperCase();
  const byCode = GUIDE_BY_CODE.get(upper);
  if (byCode) {
    return byCode;
  }
  const aliasCode = CODE_ALIASES[normalized];
  if (aliasCode) {
    return GUIDE_BY_CODE.get(aliasCode);
  }
  return COUNTRY_GUIDES.find((guide) => normalizeText(guide.name) === normalized);
}

// Finds all matching countries in a text snippet, ordered by first appearance.
function matchCountriesInText(text: string): CountryEssential[] {
  if (text.trim() === "") {
    return [];
  }
  const hits: Array<{ index: number; length: number; guide: CountryEssential }> = [];

  const normalized = normalizeText(text);
  COMBINED_TEXT_PATTERN.lastIndex = 0;
  let match = COMBINED_TEXT_PATTERN.exec(normalized);
  while (match !== null) {
    const code = TERM_TO_CODE.get(match[0]);
    const guide = code ? GUIDE_BY_CODE.get(code) : undefined;
    if (guide) {
      hits.push({ index: match.index, length: match[0].length, guide });
    }
    match = COMBINED_TEXT_PATTERN.exec(normalized);
  }

  // Match 3-letter IATA codes only when uppercase in the original string.
  UPPER_IATA_PATTERN.lastIndex = 0;
  let iataMatch = UPPER_IATA_PATTERN.exec(text);
  while (iataMatch !== null) {
    const code = UPPER_IATA_TO_CODE.get(iataMatch[0]);
    const guide = code ? GUIDE_BY_CODE.get(code) : undefined;
    if (guide) {
      hits.push({ index: iataMatch.index, length: iataMatch[0].length, guide });
    }
    iataMatch = UPPER_IATA_PATTERN.exec(text);
  }

  hits.sort((a, b) => a.index - b.index || b.length - a.length);
  const seen = new Set<string>();
  const result: CountryEssential[] = [];
  for (const hit of hits) {
    if (!seen.has(hit.guide.code)) {
      seen.add(hit.guide.code);
      result.push(hit.guide);
    }
  }
  return result;
}

function isWithinBounds(guide: CountryEssential, lat: number, lon: number): boolean {
  const [minLat, minLon, maxLat, maxLon] = guide.bounds;
  return lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;
}

// Matches a coordinate pair to the smallest-area containing country bounding box.
function matchCountryByCoords(lat: number, lon: number): CountryEssential | undefined {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return undefined;
  }
  let best: CountryEssential | undefined;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const guide of COUNTRY_GUIDES) {
    if (isWithinBounds(guide, lat, lon)) {
      const [minLat, minLon, maxLat, maxLon] = guide.bounds;
      const area = (maxLat - minLat) * (maxLon - minLon);
      if (area < bestArea) {
        bestArea = area;
        best = guide;
      }
    }
  }
  return best;
}

/**
 * Detects countries visited on a trip in itinerary order (deduplicated).
 * Uses day titles and place names/addresses first, with bounding-box coordinate fallback.
 * Skips positioning/transit-only days when regular scheduled days exist so flight origin
 * airports do not pollute the destination route order.
 */
export function detectTripCountries(trip: Trip): CountryEssential[] {
  const seen = new Set<string>();
  const detected: CountryEssential[] = [];
  const push = (guide: CountryEssential | undefined): void => {
    if (!guide || seen.has(guide.code)) {
      return;
    }
    seen.add(guide.code);
    detected.push(guide);
  };

  const placesById = new Map(trip.places.map((place) => [place.id, place]));
  const regularDays = trip.days.filter((day) => day.kind !== "bucket" && !isTransitDay(trip, day));
  const bucketDays = trip.days.filter((day) => day.kind === "bucket");
  const transitDays = trip.days.filter((day) => day.kind !== "bucket" && isTransitDay(trip, day));

  const transitDayIds = new Set(transitDays.map((day) => day.id));
  const nonTransitPlaceIds = new Set<string>();
  const transitPlaceIds = new Set<string>();

  for (const entry of trip.entries) {
    const target =
      entry.dayId !== undefined && transitDayIds.has(entry.dayId)
        ? transitPlaceIds
        : nonTransitPlaceIds;
    if (entry.placeId) {
      target.add(entry.placeId);
    }
    if (entry.toPlaceId) {
      target.add(entry.toPlaceId);
    }
  }

  const scanPlace = (placeId: string): void => {
    const place = placesById.get(placeId);
    if (!place) {
      return;
    }
    const text = place.address ? `${place.name} ${place.address}` : place.name;
    const textHits = matchCountriesInText(text);
    const hasCoords =
      place.lat !== undefined &&
      place.lon !== undefined &&
      Number.isFinite(place.lat) &&
      Number.isFinite(place.lon);

    if (hasCoords) {
      const lat = place.lat as number;
      const lon = place.lon as number;
      // Prefer text hits that agree with the place coordinates (handles border overlaps
      // like Strasbourg in FR), and ignore foreign venue names like "New York Cafe" in Budapest.
      const consistentHits = textHits.filter((guide) => isWithinBounds(guide, lat, lon));
      if (consistentHits.length > 0) {
        for (const guide of consistentHits) {
          push(guide);
        }
        return;
      }
      const coordMatch = matchCountryByCoords(lat, lon);
      if (coordMatch) {
        push(coordMatch);
        return;
      }
    }

    for (const guide of textHits) {
      push(guide);
    }
  };

  const scanDay = (dayId: string, title: string): void => {
    for (const guide of matchCountriesInText(title)) {
      push(guide);
    }
    for (const entry of trip.entries) {
      if (entry.dayId !== dayId) {
        continue;
      }
      if (entry.placeId) {
        scanPlace(entry.placeId);
      }
      if (entry.toPlaceId) {
        scanPlace(entry.toPlaceId);
      }
    }
  };

  for (const day of regularDays) {
    scanDay(day.id, day.title);
  }
  for (const day of bucketDays) {
    scanDay(day.id, day.title);
  }

  // Scan places not exclusively tied to positioning/transit days.
  for (const place of trip.places) {
    const isTransitOnly = transitPlaceIds.has(place.id) && !nonTransitPlaceIds.has(place.id);
    if (isTransitOnly && regularDays.length > 0) {
      continue;
    }
    scanPlace(place.id);
  }

  // If the entire trip consists of transit days with nothing detected yet, scan those too.
  if (detected.length === 0) {
    for (const day of transitDays) {
      scanDay(day.id, day.title);
    }
  }

  return detected;
}

/**
 * Formats a dietary, allergy, or medical field card into clean high-contrast
 * display lines for full-screen offline viewing alongside detected country emergency info.
 */
export function buildFieldCardDisplay(
  card: FieldCardInput,
  countries: readonly CountryEssential[] = [],
): FieldCardDisplay {
  const preset = card.presetId
    ? FIELD_CARD_PRESETS.find((item) => item.id === card.presetId)
    : undefined;
  const category: FieldCardCategory = card.category ?? preset?.category ?? "medical";
  const badge = BADGE_BY_CATEGORY[category];
  const headline = card.headline.trim() || preset?.headline || "Traveler safety card";
  const detailText = (card.detail ?? preset?.detail ?? "").trim();

  const metaLines: string[] = [];
  if (card.contactName?.trim() || card.contactPhone?.trim()) {
    const parts = [card.contactName?.trim(), card.contactPhone?.trim()].filter(
      (part): part is string => Boolean(part),
    );
    metaLines.push(`Emergency contact: ${parts.join(" · ")}`);
  }
  if (card.bloodType?.trim()) {
    metaLines.push(`Blood type: ${card.bloodType.trim()}`);
  }
  if (card.medications?.trim()) {
    metaLines.push(`Medications: ${card.medications.trim()}`);
  }
  if (card.notes?.trim()) {
    metaLines.push(`Notes: ${card.notes.trim()}`);
  }

  const countryLines: FieldCardCountryLine[] = countries.map((country) => {
    const helpPhraseEntry =
      country.phrases.find((phrase) => /help|doctor/i.test(phrase.meaning)) ??
      country.phrases[country.phrases.length - 1];
    const line: FieldCardCountryLine = {
      code: country.code,
      name: country.name,
      ambulance: country.emergency.ambulance,
      helpPhrase: helpPhraseEntry?.local ?? "Help! I need a doctor.",
    };
    if (country.emergency.unified) {
      line.emergencyUnified = country.emergency.unified;
    }
    if (helpPhraseEntry?.phonetic) {
      line.helpPhonetic = helpPhraseEntry.phonetic;
    }
    return line;
  });

  const plainLines: string[] = [`[${badge}] ${headline}`];
  if (detailText) {
    plainLines.push(detailText);
  }
  if (metaLines.length > 0) {
    plainLines.push("", ...metaLines);
  }
  if (countryLines.length > 0) {
    plainLines.push("");
    for (const line of countryLines) {
      const emergency = line.emergencyUnified
        ? `${line.emergencyUnified} (ambulance ${line.ambulance})`
        : `ambulance ${line.ambulance}`;
      const phonetic = line.helpPhonetic ? ` (${line.helpPhonetic})` : "";
      plainLines.push(`${line.code} · ${line.name}: ${emergency} — ${line.helpPhrase}${phonetic}`);
    }
  }

  const result: FieldCardDisplay = {
    category,
    badge,
    headline,
    metaLines,
    countryLines,
    plainText: plainLines.join("\n"),
  };
  if (detailText) {
    result.detail = detailText;
  }
  return result;
}
