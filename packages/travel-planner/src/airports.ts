// Compact, zero-dependency offline lookup table for major global airports.
import { distanceKm } from "./mapsLinks.ts";

export interface AirportInfo {
  code: string;
  name: string;
  city: string;
  lat: number;
  lon: number;
  zone: string;
}

export interface FlightEndpointInput {
  name?: string;
  code?: string;
  lat?: number;
  lon?: number;
  zone?: string;
}

export interface ResolvedFlightEndpoint {
  name: string;
  code?: string;
  lat?: number;
  lon?: number;
  zone?: string;
}

// Primary international hub for each city is listed first so city lookups pick the default hub.
const AIRPORTS: readonly AirportInfo[] = [
  // Oceania
  {
    code: "SYD",
    name: "Sydney Kingsford Smith Airport",
    city: "Sydney",
    lat: -33.9461,
    lon: 151.1772,
    zone: "Australia/Sydney",
  },
  {
    code: "MEL",
    name: "Melbourne Airport",
    city: "Melbourne",
    lat: -37.6733,
    lon: 144.8433,
    zone: "Australia/Melbourne",
  },
  {
    code: "BNE",
    name: "Brisbane Airport",
    city: "Brisbane",
    lat: -27.3842,
    lon: 153.1175,
    zone: "Australia/Brisbane",
  },
  {
    code: "PER",
    name: "Perth Airport",
    city: "Perth",
    lat: -31.9403,
    lon: 115.9672,
    zone: "Australia/Perth",
  },
  {
    code: "ADL",
    name: "Adelaide Airport",
    city: "Adelaide",
    lat: -34.945,
    lon: 138.5306,
    zone: "Australia/Adelaide",
  },
  {
    code: "CBR",
    name: "Canberra Airport",
    city: "Canberra",
    lat: -35.3069,
    lon: 149.195,
    zone: "Australia/Sydney",
  },
  {
    code: "AKL",
    name: "Auckland Airport",
    city: "Auckland",
    lat: -37.0082,
    lon: 174.785,
    zone: "Pacific/Auckland",
  },
  {
    code: "CHC",
    name: "Christchurch Airport",
    city: "Christchurch",
    lat: -43.4894,
    lon: 172.5322,
    zone: "Pacific/Auckland",
  },
  {
    code: "WLG",
    name: "Wellington Airport",
    city: "Wellington",
    lat: -41.3272,
    lon: 174.805,
    zone: "Pacific/Auckland",
  },
  {
    code: "ZQN",
    name: "Queenstown Airport",
    city: "Queenstown",
    lat: -45.0211,
    lon: 168.7392,
    zone: "Pacific/Auckland",
  },
  {
    code: "NAN",
    name: "Nadi International Airport",
    city: "Nadi",
    lat: -17.7554,
    lon: 177.443,
    zone: "Pacific/Fiji",
  },

  // Asia
  {
    code: "SIN",
    name: "Singapore Changi Airport",
    city: "Singapore",
    lat: 1.3644,
    lon: 103.9915,
    zone: "Asia/Singapore",
  },
  {
    code: "KUL",
    name: "Kuala Lumpur International Airport",
    city: "Kuala Lumpur",
    lat: 2.7456,
    lon: 101.7099,
    zone: "Asia/Kuala_Lumpur",
  },
  {
    code: "BKK",
    name: "Suvarnabhumi Airport",
    city: "Bangkok",
    lat: 13.69,
    lon: 100.7501,
    zone: "Asia/Bangkok",
  },
  {
    code: "HKT",
    name: "Phuket International Airport",
    city: "Phuket",
    lat: 8.1132,
    lon: 98.3169,
    zone: "Asia/Bangkok",
  },
  {
    code: "SGN",
    name: "Tan Son Nhat International Airport",
    city: "Ho Chi Minh City",
    lat: 10.8188,
    lon: 106.6519,
    zone: "Asia/Ho_Chi_Minh",
  },
  {
    code: "HAN",
    name: "Noi Bai International Airport",
    city: "Hanoi",
    lat: 21.2212,
    lon: 105.8072,
    zone: "Asia/Bangkok",
  },
  {
    code: "CGK",
    name: "Soekarno-Hatta International Airport",
    city: "Jakarta",
    lat: -6.1256,
    lon: 106.6559,
    zone: "Asia/Jakarta",
  },
  {
    code: "DPS",
    name: "Ngurah Rai International Airport",
    city: "Denpasar",
    lat: -8.7482,
    lon: 115.1672,
    zone: "Asia/Makassar",
  },
  {
    code: "MNL",
    name: "Ninoy Aquino International Airport",
    city: "Manila",
    lat: 14.5086,
    lon: 121.0194,
    zone: "Asia/Manila",
  },
  {
    code: "NRT",
    name: "Narita International Airport",
    city: "Tokyo",
    lat: 35.7647,
    lon: 140.3864,
    zone: "Asia/Tokyo",
  },
  {
    code: "HND",
    name: "Tokyo Haneda Airport",
    city: "Tokyo",
    lat: 35.5494,
    lon: 139.7798,
    zone: "Asia/Tokyo",
  },
  {
    code: "KIX",
    name: "Kansai International Airport",
    city: "Osaka",
    lat: 34.4347,
    lon: 135.2441,
    zone: "Asia/Tokyo",
  },
  {
    code: "CTS",
    name: "New Chitose Airport",
    city: "Sapporo",
    lat: 42.7752,
    lon: 141.6923,
    zone: "Asia/Tokyo",
  },
  {
    code: "FUK",
    name: "Fukuoka Airport",
    city: "Fukuoka",
    lat: 33.5859,
    lon: 130.451,
    zone: "Asia/Tokyo",
  },
  {
    code: "ICN",
    name: "Incheon International Airport",
    city: "Seoul",
    lat: 37.4602,
    lon: 126.4407,
    zone: "Asia/Seoul",
  },
  {
    code: "HKG",
    name: "Hong Kong International Airport",
    city: "Hong Kong",
    lat: 22.308,
    lon: 113.9185,
    zone: "Asia/Hong_Kong",
  },
  {
    code: "TPE",
    name: "Taiwan Taoyuan International Airport",
    city: "Taipei",
    lat: 25.0777,
    lon: 121.2328,
    zone: "Asia/Taipei",
  },
  {
    code: "PVG",
    name: "Shanghai Pudong International Airport",
    city: "Shanghai",
    lat: 31.1434,
    lon: 121.8052,
    zone: "Asia/Shanghai",
  },
  {
    code: "PEK",
    name: "Beijing Capital International Airport",
    city: "Beijing",
    lat: 40.0799,
    lon: 116.6031,
    zone: "Asia/Shanghai",
  },
  {
    code: "CAN",
    name: "Guangzhou Baiyun International Airport",
    city: "Guangzhou",
    lat: 23.3924,
    lon: 113.2988,
    zone: "Asia/Shanghai",
  },
  {
    code: "DEL",
    name: "Indira Gandhi International Airport",
    city: "Delhi",
    lat: 28.5562,
    lon: 77.1,
    zone: "Asia/Kolkata",
  },
  {
    code: "BOM",
    name: "Chhatrapati Shivaji Maharaj International Airport",
    city: "Mumbai",
    lat: 19.0896,
    lon: 72.8656,
    zone: "Asia/Kolkata",
  },
  {
    code: "BLR",
    name: "Kempegowda International Airport",
    city: "Bengaluru",
    lat: 13.1986,
    lon: 77.7066,
    zone: "Asia/Kolkata",
  },
  {
    code: "CMB",
    name: "Bandaranaike International Airport",
    city: "Colombo",
    lat: 7.1808,
    lon: 79.8841,
    zone: "Asia/Colombo",
  },

  // Middle East
  {
    code: "DXB",
    name: "Dubai International Airport",
    city: "Dubai",
    lat: 25.2532,
    lon: 55.3657,
    zone: "Asia/Dubai",
  },
  {
    code: "DOH",
    name: "Hamad International Airport",
    city: "Doha",
    lat: 25.2731,
    lon: 51.6081,
    zone: "Asia/Qatar",
  },
  {
    code: "AUH",
    name: "Zayed International Airport",
    city: "Abu Dhabi",
    lat: 24.433,
    lon: 54.6511,
    zone: "Asia/Dubai",
  },
  {
    code: "IST",
    name: "Istanbul Airport",
    city: "Istanbul",
    lat: 41.2753,
    lon: 28.7519,
    zone: "Europe/Istanbul",
  },
  {
    code: "SAW",
    name: "Sabiha Gokcen International Airport",
    city: "Istanbul",
    lat: 40.8986,
    lon: 29.3092,
    zone: "Europe/Istanbul",
  },
  {
    code: "TLV",
    name: "Ben Gurion Airport",
    city: "Tel Aviv",
    lat: 32.0114,
    lon: 34.8867,
    zone: "Asia/Jerusalem",
  },
  {
    code: "AMM",
    name: "Queen Alia International Airport",
    city: "Amman",
    lat: 31.7226,
    lon: 35.9932,
    zone: "Asia/Amman",
  },
  {
    code: "MCT",
    name: "Muscat International Airport",
    city: "Muscat",
    lat: 23.5933,
    lon: 58.2844,
    zone: "Asia/Muscat",
  },

  // Europe
  {
    code: "LHR",
    name: "London Heathrow Airport",
    city: "London",
    lat: 51.47,
    lon: -0.4543,
    zone: "Europe/London",
  },
  {
    code: "LGW",
    name: "London Gatwick Airport",
    city: "London",
    lat: 51.1537,
    lon: -0.1821,
    zone: "Europe/London",
  },
  {
    code: "STN",
    name: "London Stansted Airport",
    city: "London",
    lat: 51.885,
    lon: 0.235,
    zone: "Europe/London",
  },
  {
    code: "MAN",
    name: "Manchester Airport",
    city: "Manchester",
    lat: 53.3537,
    lon: -2.275,
    zone: "Europe/London",
  },
  {
    code: "EDI",
    name: "Edinburgh Airport",
    city: "Edinburgh",
    lat: 55.95,
    lon: -3.3725,
    zone: "Europe/London",
  },
  {
    code: "CDG",
    name: "Paris Charles de Gaulle Airport",
    city: "Paris",
    lat: 49.0097,
    lon: 2.5479,
    zone: "Europe/Paris",
  },
  {
    code: "ORY",
    name: "Paris Orly Airport",
    city: "Paris",
    lat: 48.7262,
    lon: 2.3652,
    zone: "Europe/Paris",
  },
  {
    code: "NCE",
    name: "Nice Cote d'Azur Airport",
    city: "Nice",
    lat: 43.6584,
    lon: 7.2159,
    zone: "Europe/Paris",
  },
  {
    code: "AMS",
    name: "Amsterdam Airport Schiphol",
    city: "Amsterdam",
    lat: 52.3105,
    lon: 4.7683,
    zone: "Europe/Amsterdam",
  },
  {
    code: "BRU",
    name: "Brussels Airport",
    city: "Brussels",
    lat: 50.9014,
    lon: 4.4844,
    zone: "Europe/Brussels",
  },
  {
    code: "FRA",
    name: "Frankfurt Airport",
    city: "Frankfurt",
    lat: 50.0379,
    lon: 8.5622,
    zone: "Europe/Berlin",
  },
  {
    code: "MUC",
    name: "Munich Airport",
    city: "Munich",
    lat: 48.3537,
    lon: 11.775,
    zone: "Europe/Berlin",
  },
  {
    code: "BER",
    name: "Berlin Brandenburg Airport",
    city: "Berlin",
    lat: 52.3667,
    lon: 13.5033,
    zone: "Europe/Berlin",
  },
  {
    code: "ZRH",
    name: "Zurich Airport",
    city: "Zurich",
    lat: 47.4647,
    lon: 8.5492,
    zone: "Europe/Zurich",
  },
  {
    code: "GVA",
    name: "Geneva Airport",
    city: "Geneva",
    lat: 46.2381,
    lon: 6.1089,
    zone: "Europe/Zurich",
  },
  {
    code: "VIE",
    name: "Vienna International Airport",
    city: "Vienna",
    lat: 48.1103,
    lon: 16.5697,
    zone: "Europe/Vienna",
  },
  {
    code: "BUD",
    name: "Budapest Ferenc Liszt International Airport",
    city: "Budapest",
    lat: 47.4369,
    lon: 19.2556,
    zone: "Europe/Budapest",
  },
  {
    code: "PRG",
    name: "Vaclav Havel Airport Prague",
    city: "Prague",
    lat: 50.1008,
    lon: 14.26,
    zone: "Europe/Prague",
  },
  {
    code: "BEG",
    name: "Belgrade Nikola Tesla Airport",
    city: "Belgrade",
    lat: 44.8184,
    lon: 20.3091,
    zone: "Europe/Belgrade",
  },
  {
    code: "INI",
    name: "Nis Constantine the Great Airport",
    city: "Nis",
    lat: 43.3373,
    lon: 21.8537,
    zone: "Europe/Belgrade",
  },
  {
    code: "SOF",
    name: "Sofia Airport",
    city: "Sofia",
    lat: 42.6952,
    lon: 23.4062,
    zone: "Europe/Sofia",
  },
  {
    code: "SKP",
    name: "Skopje International Airport",
    city: "Skopje",
    lat: 41.9616,
    lon: 21.6214,
    zone: "Europe/Skopje",
  },
  {
    code: "TIA",
    name: "Tirana International Airport",
    city: "Tirana",
    lat: 41.4147,
    lon: 19.7206,
    zone: "Europe/Tirane",
  },
  {
    code: "SJJ",
    name: "Sarajevo International Airport",
    city: "Sarajevo",
    lat: 43.8246,
    lon: 18.3315,
    zone: "Europe/Sarajevo",
  },
  {
    code: "TGD",
    name: "Podgorica Airport",
    city: "Podgorica",
    lat: 42.3594,
    lon: 19.2519,
    zone: "Europe/Podgorica",
  },
  {
    code: "OTP",
    name: "Henri Coanda International Airport",
    city: "Bucharest",
    lat: 44.5711,
    lon: 26.085,
    zone: "Europe/Bucharest",
  },
  {
    code: "ZAG",
    name: "Zagreb Airport",
    city: "Zagreb",
    lat: 45.7429,
    lon: 16.0688,
    zone: "Europe/Zagreb",
  },
  {
    code: "LJU",
    name: "Ljubljana Joze Pucnik Airport",
    city: "Ljubljana",
    lat: 46.2237,
    lon: 14.4576,
    zone: "Europe/Ljubljana",
  },
  {
    code: "BTS",
    name: "M. R. Stefanik Airport",
    city: "Bratislava",
    lat: 48.1702,
    lon: 17.2127,
    zone: "Europe/Bratislava",
  },
  {
    code: "RIX",
    name: "Riga International Airport",
    city: "Riga",
    lat: 56.9236,
    lon: 23.9711,
    zone: "Europe/Riga",
  },
  {
    code: "TLL",
    name: "Tallinn Airport",
    city: "Tallinn",
    lat: 59.4133,
    lon: 24.8328,
    zone: "Europe/Tallinn",
  },
  {
    code: "VNO",
    name: "Vilnius Airport",
    city: "Vilnius",
    lat: 54.6341,
    lon: 25.2858,
    zone: "Europe/Vilnius",
  },
  {
    code: "FCO",
    name: "Leonardo da Vinci–Fiumicino Airport",
    city: "Rome",
    lat: 41.8003,
    lon: 12.2389,
    zone: "Europe/Rome",
  },
  {
    code: "MXP",
    name: "Milan Malpensa Airport",
    city: "Milan",
    lat: 45.6301,
    lon: 8.7255,
    zone: "Europe/Rome",
  },
  {
    code: "VCE",
    name: "Venice Marco Polo Airport",
    city: "Venice",
    lat: 45.5053,
    lon: 12.3519,
    zone: "Europe/Rome",
  },
  {
    code: "NAP",
    name: "Naples International Airport",
    city: "Naples",
    lat: 40.886,
    lon: 14.2908,
    zone: "Europe/Rome",
  },
  {
    code: "BCN",
    name: "Barcelona-El Prat Airport",
    city: "Barcelona",
    lat: 41.2974,
    lon: 2.0833,
    zone: "Europe/Madrid",
  },
  {
    code: "MAD",
    name: "Adolfo Suarez Madrid-Barajas Airport",
    city: "Madrid",
    lat: 40.4719,
    lon: -3.5626,
    zone: "Europe/Madrid",
  },
  {
    code: "AGP",
    name: "Malaga Airport",
    city: "Malaga",
    lat: 36.6749,
    lon: -4.4991,
    zone: "Europe/Madrid",
  },
  {
    code: "LIS",
    name: "Humberto Delgado Airport",
    city: "Lisbon",
    lat: 38.7742,
    lon: -9.1342,
    zone: "Europe/Lisbon",
  },
  {
    code: "OPO",
    name: "Francisco Sa Carneiro Airport",
    city: "Porto",
    lat: 41.2481,
    lon: -8.6814,
    zone: "Europe/Lisbon",
  },
  {
    code: "ATH",
    name: "Athens International Airport",
    city: "Athens",
    lat: 37.9364,
    lon: 23.9445,
    zone: "Europe/Athens",
  },
  {
    code: "DUB",
    name: "Dublin Airport",
    city: "Dublin",
    lat: 53.4213,
    lon: -6.2701,
    zone: "Europe/Dublin",
  },
  {
    code: "CPH",
    name: "Copenhagen Airport",
    city: "Copenhagen",
    lat: 55.618,
    lon: 12.656,
    zone: "Europe/Copenhagen",
  },
  {
    code: "ARN",
    name: "Stockholm Arlanda Airport",
    city: "Stockholm",
    lat: 59.6519,
    lon: 17.9186,
    zone: "Europe/Stockholm",
  },
  {
    code: "OSL",
    name: "Oslo Gardermoen Airport",
    city: "Oslo",
    lat: 60.1939,
    lon: 11.1004,
    zone: "Europe/Oslo",
  },
  {
    code: "HEL",
    name: "Helsinki-Vantaa Airport",
    city: "Helsinki",
    lat: 60.3172,
    lon: 24.9633,
    zone: "Europe/Helsinki",
  },
  {
    code: "KEF",
    name: "Keflavik International Airport",
    city: "Reykjavik",
    lat: 63.985,
    lon: -22.6056,
    zone: "Atlantic/Reykjavik",
  },
  {
    code: "WAW",
    name: "Warsaw Chopin Airport",
    city: "Warsaw",
    lat: 52.1657,
    lon: 20.9671,
    zone: "Europe/Warsaw",
  },
  {
    code: "KRK",
    name: "Krakow John Paul II International Airport",
    city: "Krakow",
    lat: 50.0777,
    lon: 19.7848,
    zone: "Europe/Warsaw",
  },

  // North America
  {
    code: "JFK",
    name: "John F. Kennedy International Airport",
    city: "New York",
    lat: 40.6413,
    lon: -73.7781,
    zone: "America/New_York",
  },
  {
    code: "EWR",
    name: "Newark Liberty International Airport",
    city: "Newark",
    lat: 40.6895,
    lon: -74.1745,
    zone: "America/New_York",
  },
  {
    code: "LGA",
    name: "LaGuardia Airport",
    city: "New York",
    lat: 40.7769,
    lon: -73.874,
    zone: "America/New_York",
  },
  {
    code: "BOS",
    name: "Boston Logan International Airport",
    city: "Boston",
    lat: 42.3656,
    lon: -71.0096,
    zone: "America/New_York",
  },
  {
    code: "PHL",
    name: "Philadelphia International Airport",
    city: "Philadelphia",
    lat: 39.8729,
    lon: -75.2437,
    zone: "America/New_York",
  },
  {
    code: "IAD",
    name: "Washington Dulles International Airport",
    city: "Washington",
    lat: 38.9531,
    lon: -77.4565,
    zone: "America/New_York",
  },
  {
    code: "DCA",
    name: "Ronald Reagan Washington National Airport",
    city: "Washington",
    lat: 38.8512,
    lon: -77.0402,
    zone: "America/New_York",
  },
  {
    code: "ORD",
    name: "O'Hare International Airport",
    city: "Chicago",
    lat: 41.9742,
    lon: -87.9073,
    zone: "America/Chicago",
  },
  {
    code: "ATL",
    name: "Hartsfield-Jackson Atlanta International Airport",
    city: "Atlanta",
    lat: 33.6407,
    lon: -84.4277,
    zone: "America/New_York",
  },
  {
    code: "MIA",
    name: "Miami International Airport",
    city: "Miami",
    lat: 25.7959,
    lon: -80.287,
    zone: "America/New_York",
  },
  {
    code: "IAH",
    name: "George Bush Intercontinental Airport",
    city: "Houston",
    lat: 29.9902,
    lon: -95.3368,
    zone: "America/Chicago",
  },
  {
    code: "DFW",
    name: "Dallas/Fort Worth International Airport",
    city: "Dallas",
    lat: 32.8998,
    lon: -97.0403,
    zone: "America/Chicago",
  },
  {
    code: "DEN",
    name: "Denver International Airport",
    city: "Denver",
    lat: 39.8561,
    lon: -104.6737,
    zone: "America/Denver",
  },
  {
    code: "SLC",
    name: "Salt Lake City International Airport",
    city: "Salt Lake City",
    lat: 40.7899,
    lon: -111.9791,
    zone: "America/Denver",
  },
  {
    code: "PHX",
    name: "Phoenix Sky Harbor International Airport",
    city: "Phoenix",
    lat: 33.4342,
    lon: -112.0116,
    zone: "America/Phoenix",
  },
  {
    code: "LAS",
    name: "Harry Reid International Airport",
    city: "Las Vegas",
    lat: 36.084,
    lon: -115.1537,
    zone: "America/Los_Angeles",
  },
  {
    code: "LAX",
    name: "Los Angeles International Airport",
    city: "Los Angeles",
    lat: 33.9416,
    lon: -118.4085,
    zone: "America/Los_Angeles",
  },
  {
    code: "SAN",
    name: "San Diego International Airport",
    city: "San Diego",
    lat: 32.7338,
    lon: -117.1933,
    zone: "America/Los_Angeles",
  },
  {
    code: "SFO",
    name: "San Francisco International Airport",
    city: "San Francisco",
    lat: 37.6213,
    lon: -122.379,
    zone: "America/Los_Angeles",
  },
  {
    code: "SEA",
    name: "Seattle-Tacoma International Airport",
    city: "Seattle",
    lat: 47.4502,
    lon: -122.3088,
    zone: "America/Los_Angeles",
  },
  {
    code: "PDX",
    name: "Portland International Airport",
    city: "Portland",
    lat: 45.5898,
    lon: -122.5951,
    zone: "America/Los_Angeles",
  },
  {
    code: "HNL",
    name: "Daniel K. Inouye International Airport",
    city: "Honolulu",
    lat: 21.3245,
    lon: -157.9251,
    zone: "Pacific/Honolulu",
  },
  {
    code: "YVR",
    name: "Vancouver International Airport",
    city: "Vancouver",
    lat: 49.1967,
    lon: -123.1815,
    zone: "America/Vancouver",
  },
  {
    code: "YYZ",
    name: "Toronto Pearson International Airport",
    city: "Toronto",
    lat: 43.6777,
    lon: -79.6248,
    zone: "America/Toronto",
  },
  {
    code: "YUL",
    name: "Montreal-Trudeau International Airport",
    city: "Montreal",
    lat: 45.4706,
    lon: -73.7408,
    zone: "America/Toronto",
  },
  {
    code: "YYC",
    name: "Calgary International Airport",
    city: "Calgary",
    lat: 51.1215,
    lon: -114.0076,
    zone: "America/Edmonton",
  },
  {
    code: "MEX",
    name: "Mexico City International Airport",
    city: "Mexico City",
    lat: 19.4363,
    lon: -99.0721,
    zone: "America/Mexico_City",
  },
  {
    code: "CUN",
    name: "Cancun International Airport",
    city: "Cancun",
    lat: 21.0365,
    lon: -86.8771,
    zone: "America/Cancun",
  },

  // South America
  {
    code: "GRU",
    name: "Sao Paulo-Guarulhos International Airport",
    city: "Sao Paulo",
    lat: -23.4356,
    lon: -46.4731,
    zone: "America/Sao_Paulo",
  },
  {
    code: "GIG",
    name: "Rio de Janeiro-Galeao International Airport",
    city: "Rio de Janeiro",
    lat: -22.809,
    lon: -43.2506,
    zone: "America/Sao_Paulo",
  },
  {
    code: "EZE",
    name: "Ministro Pistarini International Airport",
    city: "Buenos Aires",
    lat: -34.8222,
    lon: -58.5358,
    zone: "America/Argentina/Buenos_Aires",
  },
  {
    code: "SCL",
    name: "Arturo Merino Benitez International Airport",
    city: "Santiago",
    lat: -33.393,
    lon: -70.7858,
    zone: "America/Santiago",
  },
  {
    code: "BOG",
    name: "El Dorado International Airport",
    city: "Bogota",
    lat: 4.7016,
    lon: -74.1469,
    zone: "America/Bogota",
  },
  {
    code: "LIM",
    name: "Jorge Chavez International Airport",
    city: "Lima",
    lat: -12.0219,
    lon: -77.1143,
    zone: "America/Lima",
  },

  // Africa
  {
    code: "JNB",
    name: "O. R. Tambo International Airport",
    city: "Johannesburg",
    lat: -26.1392,
    lon: 28.246,
    zone: "Africa/Johannesburg",
  },
  {
    code: "CPT",
    name: "Cape Town International Airport",
    city: "Cape Town",
    lat: -33.9715,
    lon: 18.6021,
    zone: "Africa/Johannesburg",
  },
  {
    code: "CAI",
    name: "Cairo International Airport",
    city: "Cairo",
    lat: 30.1219,
    lon: 31.4056,
    zone: "Africa/Cairo",
  },
  {
    code: "CMN",
    name: "Mohammed V International Airport",
    city: "Casablanca",
    lat: 33.3675,
    lon: -7.5898,
    zone: "Africa/Casablanca",
  },
  {
    code: "NBO",
    name: "Jomo Kenyatta International Airport",
    city: "Nairobi",
    lat: -1.3192,
    lon: 36.9278,
    zone: "Africa/Nairobi",
  },
  {
    code: "ADD",
    name: "Bole International Airport",
    city: "Addis Ababa",
    lat: 8.9779,
    lon: 38.7993,
    zone: "Africa/Addis_Ababa",
  },
];

const CITY_ALIASES: Readonly<Record<string, string>> = {
  nyc: "JFK",
  "new york city": "JFK",
  "washington dc": "IAD",
  "washington d.c.": "IAD",
  bali: "DPS",
  saigon: "SGN",
  bangalore: "BLR",
  "osaka/kyoto": "KIX",
  kyoto: "KIX",
  rome: "FCO",
  oahu: "HNL",
  sf: "SFO",
  la: "LAX",
};

const BY_CODE = new Map<string, AirportInfo>();
const BY_CITY = new Map<string, AirportInfo>();

function normalizeCityKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

for (const airport of AIRPORTS) {
  BY_CODE.set(airport.code, airport);
  const cityKey = normalizeCityKey(airport.city);
  if (!BY_CITY.has(cityKey)) {
    BY_CITY.set(cityKey, airport);
  }
}

const IATA_CODE_PATTERN = /^[A-Z]{3}$/;
const DEFAULT_MAX_AIRPORT_ZONE_KM = 600;

// Returns the IANA timezone of the nearest bundled hub airport within maxDistanceKm.
export function lookupNearestAirportZone(
  lat: number,
  lon: number,
  maxDistanceKm = DEFAULT_MAX_AIRPORT_ZONE_KM,
): string | undefined {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) {
    return undefined;
  }
  const target = { lat, lon };
  let bestZone: string | undefined;
  let bestKm = maxDistanceKm;
  for (const airport of AIRPORTS) {
    const km = distanceKm(target, airport);
    if (km <= bestKm) {
      bestKm = km;
      bestZone = airport.zone;
    }
  }
  return bestZone;
}

// Looks up an airport by its 3-letter IATA code (case-insensitive, trimmed).
export function lookupAirportByCode(code: string): AirportInfo | undefined {
  const normalized = code.trim().toUpperCase();
  if (!IATA_CODE_PATTERN.test(normalized)) {
    return undefined;
  }
  return BY_CODE.get(normalized);
}

// Looks up the primary airport for a city name (case-insensitive, accent-folded, trimmed).
export function lookupAirportByCity(city: string): AirportInfo | undefined {
  const normalized = normalizeCityKey(city);
  if (normalized === "") {
    return undefined;
  }
  const direct = BY_CITY.get(normalized);
  if (direct !== undefined) {
    return direct;
  }
  const aliasCode = CITY_ALIASES[normalized];
  if (aliasCode !== undefined) {
    return BY_CODE.get(aliasCode);
  }
  // Support "Paris, France" or "Tokyo, Japan" by retrying the leading city segment.
  const commaIdx = normalized.indexOf(",");
  if (commaIdx > 0) {
    const head = normalized.slice(0, commaIdx).trim();
    const headMatch = BY_CITY.get(head);
    if (headMatch !== undefined) {
      return headMatch;
    }
    const headAlias = CITY_ALIASES[head];
    if (headAlias !== undefined) {
      return BY_CODE.get(headAlias);
    }
  }
  return undefined;
}

// Enriches a flight endpoint with offline airport code, coordinates, and IANA timezone without
// overwriting caller-supplied values.
export function resolveFlightEndpoint(input: FlightEndpointInput): ResolvedFlightEndpoint {
  const rawName = input.name?.trim() ?? "";
  const rawCode = input.code?.trim().toUpperCase() ?? "";
  const rawZone = input.zone?.trim() ?? "";

  let matched: AirportInfo | undefined;
  if (rawCode !== "") {
    matched = lookupAirportByCode(rawCode);
  }
  if (matched === undefined && rawName !== "") {
    matched = lookupAirportByCode(rawName) ?? lookupAirportByCity(rawName);
  }

  const name = rawName !== "" ? rawName : (matched?.name ?? rawCode);
  const code = rawCode !== "" ? rawCode : matched?.code;
  const lat = input.lat !== undefined ? input.lat : matched?.lat;
  const lon = input.lon !== undefined ? input.lon : matched?.lon;
  const zone = rawZone !== "" ? rawZone : matched?.zone;

  return {
    name,
    ...(code !== undefined ? { code } : {}),
    ...(lat !== undefined ? { lat } : {}),
    ...(lon !== undefined ? { lon } : {}),
    ...(zone !== undefined ? { zone } : {}),
  };
}
