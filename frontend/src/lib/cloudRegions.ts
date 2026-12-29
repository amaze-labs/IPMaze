/**
 * Where a region code is, for a cloud site without coordinates (#717). Each
 * row is what the provider's own public documentation says; a row that can't
 * be confirmed there stays out. Where the documentation gives only an area
 * (a state, a country), the area is the place. A code used for two cities
 * has two rows: the form asks, it never guesses.
 */
export interface CloudRegion {
  code: string;
  city: string;
  lat: number;
  lon: number;
}

export interface RegionPlace {
  city: string;
  lat: number;
  lon: number;
}

// City (or area) → one representative point; only ever drawn zoomed out.
const PLACES = {
  "Abu Dhabi": [24.45, 54.38],
  Amsterdam: [52.37, 4.9],
  Ashburn: [39.04, -77.49],
  Atlanta: [33.75, -84.39],
  Auckland: [-36.85, 174.76],
  Bahrain: [26.07, 50.55],
  Bangalore: [12.97, 77.59],
  Bangkok: [13.76, 100.5],
  Batam: [1.08, 104.03],
  Beijing: [39.9, 116.41],
  Berlin: [52.52, 13.4],
  Bogotá: [4.71, -74.07],
  Brussels: [50.85, 4.35],
  Busan: [35.18, 129.08],
  California: [37.0, -120.0],
  Canberra: [-35.28, 149.13],
  Calgary: [51.05, -114.07],
  "Cape Town": [-33.92, 18.42],
  Cardiff: [51.48, -3.18],
  Casablanca: [33.57, -7.59],
  "Changhua County": [24.08, 120.54],
  Chengdu: [30.57, 104.07],
  Chennai: [13.08, 80.27],
  Chicago: [41.88, -87.63],
  Chuncheon: [37.88, 127.73],
  Columbus: [39.96, -83.0],
  Copenhagen: [55.68, 12.57],
  "Council Bluffs": [41.26, -95.86],
  Dallas: [32.78, -96.8],
  Dammam: [26.43, 50.1],
  Delhi: [28.61, 77.21],
  Doha: [25.29, 51.53],
  Dubai: [25.2, 55.27],
  Dublin: [53.35, -6.26],
  Eemshaven: [53.44, 6.83],
  Falkenstein: [50.48, 12.37],
  Frankfurt: [50.11, 8.68],
  Gävle: [60.67, 17.14],
  Geneva: [46.2, 6.14],
  Guangzhou: [23.13, 113.26],
  Hamina: [60.57, 27.2],
  Hangzhou: [30.27, 120.16],
  Helsinki: [60.17, 24.94],
  Heyuan: [23.74, 114.7],
  Hillsboro: [45.52, -122.99],
  Hohhot: [40.84, 111.75],
  "Hong Kong": [22.32, 114.17],
  Hyderabad: [17.39, 78.49],
  Illinois: [40.0, -89.0],
  Iowa: [42.0, -93.5],
  Ireland: [53.3, -7.7],
  Israel: [31.5, 34.9],
  Jakarta: [-6.21, 106.85],
  Jeddah: [21.49, 39.19],
  Jerusalem: [31.77, 35.21],
  Johannesburg: [-26.2, 28.05],
  Johor: [1.49, 103.74],
  Jovanovac: [44.05, 20.83],
  "Kansas City": [39.1, -94.58],
  "Kuala Lumpur": [3.14, 101.69],
  Kulai: [1.66, 103.6],
  "Las Vegas": [36.17, -115.14],
  London: [51.51, -0.13],
  "Los Angeles": [34.05, -118.24],
  Madrid: [40.42, -3.7],
  Malaysia: [3.14, 101.69],
  Manila: [14.6, 120.98],
  Marseille: [43.3, 5.37],
  Melbourne: [-37.81, 144.96],
  Memphis: [35.15, -90.05],
  Mexico: [23.6, -102.55],
  Milan: [45.46, 9.19],
  "Moncks Corner": [33.2, -80.01],
  Monterrey: [25.69, -100.32],
  Montréal: [45.5, -73.57],
  Mumbai: [19.08, 72.88],
  "N. California": [37.35, -121.95],
  "N. Virginia": [39.04, -77.49],
  Netherlands: [52.2, 5.3],
  "New South Wales": [-33.87, 151.21],
  "New York": [40.71, -74.01],
  "New Zealand": [-36.85, 174.76],
  Newport: [51.59, -3.0],
  Norway: [59.91, 10.75],
  Nuremberg: [49.45, 11.08],
  Ohio: [40.0, -83.0],
  Oregon: [44.0, -120.5],
  Osaka: [34.69, 135.5],
  Paris: [48.86, 2.35],
  Phoenix: [33.45, -112.07],
  Pune: [18.52, 73.86],
  Qingdao: [36.07, 120.38],
  Quebec: [46.81, -71.21],
  Querétaro: [20.59, -100.39],
  Richmond: [37.54, -77.44],
  Rio: [-22.91, -43.17],
  Riyadh: [24.71, 46.68],
  "Salt Lake City": [40.76, -111.89],
  "San Francisco": [37.77, -122.42],
  "San Jose": [37.34, -121.89],
  Santiago: [-33.45, -70.67],
  "São Paulo": [-23.55, -46.63],
  Senai: [1.6, 103.65],
  Seoul: [37.57, 126.98],
  Shanghai: [31.23, 121.47],
  Shenzhen: [22.54, 114.06],
  "Silicon Valley": [37.35, -121.95],
  Singapore: [1.35, 103.82],
  Spain: [40.0, -3.7],
  "St. Ghislain": [50.45, 3.82],
  Stockholm: [59.33, 18.07],
  Sydney: [-33.87, 151.21],
  Taipei: [25.03, 121.57],
  "Tel Aviv": [32.09, 34.78],
  Texas: [31.0, -99.0],
  Thailand: [13.76, 100.5],
  "The Dalles": [45.59, -121.18],
  Tokyo: [35.68, 139.69],
  Toronto: [43.65, -79.38],
  Turin: [45.07, 7.69],
  Ulanqab: [41.0, 113.13],
  "United Arab Emirates": [24.0, 54.0],
  Valparaíso: [-33.05, -71.62],
  Victoria: [-37.81, 144.96],
  Vienna: [48.21, 16.37],
  Vinhedo: [-23.03, -46.98],
  Virginia: [37.5, -78.85],
  Warsaw: [52.23, 21.01],
  Washington: [47.4, -120.5],
  Wuhan: [30.59, 114.31],
  Wyoming: [43.0, -107.5],
  Zhangjiakou: [40.77, 114.88],
  Zhongwei: [37.5, 105.19],
  Zurich: [47.37, 8.54],
} satisfies Record<string, [number, number]>;

type City = keyof typeof PLACES;

// `code:City`, one group per source.
const SOURCES: string[] = [
  `us-east-1:N. Virginia,us-east-2:Ohio,us-west-1:N. California,us-west-2:Oregon,
   af-south-1:Cape Town,ap-east-1:Hong Kong,ap-east-2:Taipei,ap-south-1:Mumbai,
   ap-south-2:Hyderabad,ap-southeast-1:Singapore,ap-southeast-2:Sydney,
   ap-southeast-3:Jakarta,ap-southeast-4:Melbourne,ap-southeast-5:Malaysia,
   ap-southeast-6:New Zealand,ap-southeast-7:Thailand,ap-northeast-1:Tokyo,
   ap-northeast-2:Seoul,ap-northeast-3:Osaka,ca-central-1:Montréal,
   ca-west-1:Calgary,eu-central-1:Frankfurt,eu-central-2:Zurich,eu-west-1:Dublin,
   eu-west-2:London,eu-west-3:Paris,eu-south-1:Milan,eu-south-2:Spain,eu-north-1:Stockholm,
   il-central-1:Tel Aviv,me-south-1:Bahrain,me-central-1:United Arab Emirates,
   mx-central-1:Mexico,sa-east-1:São Paulo`,
  `australiacentral:Canberra,australiacentral2:Canberra,australiaeast:New South Wales,
   australiasoutheast:Victoria,austriaeast:Vienna,belgiumcentral:Brussels,
   brazilsouth:São Paulo,brazilsoutheast:Rio,canadacentral:Toronto,canadaeast:Quebec,
   centralindia:Pune,centralus:Iowa,chilecentral:Santiago,denmarkeast:Copenhagen,
   eastasia:Hong Kong,eastus:Virginia,eastus2:Virginia,francecentral:Paris,
   francesouth:Marseille,germanynorth:Berlin,germanywestcentral:Frankfurt,
   indiasouthcentral:Hyderabad,indonesiacentral:Jakarta,israelcentral:Israel,
   italynorth:Milan,japaneast:Tokyo,japanwest:Osaka,koreacentral:Seoul,
   koreasouth:Busan,malaysiawest:Kuala Lumpur,mexicocentral:Querétaro,
   newzealandnorth:Auckland,northcentralus:Illinois,northeurope:Ireland,
   norwayeast:Norway,norwaywest:Norway,polandcentral:Warsaw,qatarcentral:Doha,
   saudiarabiaeast:Dammam,southafricanorth:Johannesburg,
   southafricawest:Cape Town,southcentralus:Texas,
   southindia:Chennai,southeastasia:Singapore,southeastasia3:Senai,
   spaincentral:Madrid,swedencentral:Gävle,switzerlandnorth:Zurich,
   switzerlandwest:Geneva,taiwannorth:Taipei,uaecentral:Abu Dhabi,uaenorth:Dubai,
   uksouth:London,ukwest:Cardiff,westcentralus:Wyoming,westeurope:Netherlands,
   westindia:Mumbai,westus:California,westus2:Washington,westus3:Phoenix`,
  `africa-south1:Johannesburg,asia-east1:Changhua County,asia-east2:Hong Kong,
   asia-northeast1:Tokyo,asia-northeast2:Osaka,asia-northeast3:Seoul,
   asia-south1:Mumbai,asia-south2:Delhi,asia-southeast1:Singapore,
   asia-southeast2:Jakarta,asia-southeast3:Bangkok,australia-southeast1:Sydney,
   australia-southeast2:Melbourne,europe-central2:Warsaw,europe-north1:Hamina,
   europe-north2:Stockholm,europe-southwest1:Madrid,europe-west1:St. Ghislain,
   europe-west10:Berlin,europe-west12:Turin,europe-west2:London,
   europe-west3:Frankfurt,europe-west4:Eemshaven,europe-west6:Zurich,
   europe-west8:Milan,europe-west9:Paris,me-central1:Doha,me-central2:Dammam,
   me-west1:Tel Aviv,northamerica-northeast1:Montréal,
   northamerica-northeast2:Toronto,northamerica-south1:Querétaro,
   southamerica-east1:São Paulo,southamerica-west1:Santiago,
   us-central1:Council Bluffs,us-east1:Moncks Corner,us-east4:Ashburn,
   us-east5:Columbus,us-south1:Dallas,us-west1:The Dalles,us-west2:Los Angeles,
   us-west3:Salt Lake City,us-west4:Las Vegas`,
  `fsn1:Falkenstein,nbg1:Nuremberg,hel1:Helsinki,ash:Ashburn,hil:Hillsboro,sin:Singapore`,
  `nyc1:New York,nyc2:New York,nyc3:New York,ams3:Amsterdam,sfo2:San Francisco,
   sfo3:San Francisco,sgp1:Singapore,lon1:London,fra1:Frankfurt,tor1:Toronto,
   blr1:Bangalore,syd1:Sydney,atl1:Atlanta,ric1:Richmond,mkc1:Kansas City,mem1:Memphis`,
  `ap-sydney-1:Sydney,ap-melbourne-1:Melbourne,sa-saopaulo-1:São Paulo,
   sa-vinhedo-1:Vinhedo,ca-montreal-1:Montréal,ca-toronto-1:Toronto,
   sa-santiago-1:Santiago,sa-valparaiso-1:Valparaíso,sa-bogota-1:Bogotá,
   eu-paris-1:Paris,eu-marseille-1:Marseille,eu-frankfurt-1:Frankfurt,
   ap-hyderabad-1:Hyderabad,ap-mumbai-1:Mumbai,ap-batam-1:Batam,
   il-jerusalem-1:Jerusalem,eu-milan-1:Milan,eu-turin-1:Turin,ap-osaka-1:Osaka,
   ap-tokyo-1:Tokyo,ap-kulai-2:Kulai,mx-queretaro-1:Querétaro,
   mx-monterrey-1:Monterrey,af-casablanca-1:Casablanca,eu-amsterdam-1:Amsterdam,
   me-riyadh-1:Riyadh,me-jeddah-1:Jeddah,eu-jovanovac-1:Jovanovac,
   ap-singapore-1:Singapore,ap-singapore-2:Singapore,
   af-johannesburg-1:Johannesburg,ap-seoul-1:Seoul,ap-chuncheon-1:Chuncheon,
   eu-madrid-1:Madrid,eu-madrid-3:Madrid,eu-stockholm-1:Stockholm,
   eu-zurich-1:Zurich,me-abudhabi-1:Abu Dhabi,me-dubai-1:Dubai,
   uk-london-1:London,uk-cardiff-1:Newport,us-ashburn-1:Ashburn,
   us-chicago-1:Chicago,us-phoenix-1:Phoenix,us-sanjose-1:San Jose`,
  `cn-qingdao:Qingdao,cn-beijing:Beijing,cn-zhangjiakou:Zhangjiakou,
   cn-huhehaote:Hohhot,cn-wulanchabu:Ulanqab,cn-hangzhou:Hangzhou,
   cn-shanghai:Shanghai,cn-wuhan-lr:Wuhan,cn-shenzhen:Shenzhen,cn-heyuan:Heyuan,
   cn-guangzhou:Guangzhou,cn-chengdu:Chengdu,cn-zhongwei:Zhongwei,
   cn-hongkong:Hong Kong,ap-southeast-1:Singapore,ap-southeast-3:Kuala Lumpur,
   ap-southeast-5:Jakarta,ap-southeast-6:Manila,ap-southeast-7:Bangkok,
   ap-southeast-8:Johor,ap-northeast-1:Tokyo,ap-northeast-2:Seoul,
   us-west-1:Silicon Valley,us-east-1:Virginia,eu-central-1:Frankfurt,
   eu-west-1:London,eu-west-2:Paris,eu-west-3:Amsterdam,me-east-1:Dubai,
   me-central-1:Riyadh,na-south-1:Mexico,sa-east-1:São Paulo`,
];

export const CLOUD_REGIONS: CloudRegion[] = SOURCES.flatMap((source) =>
  source.split(",").map((pair) => {
    const [code, city] = pair.trim().split(":") as [string, City];
    const [lat, lon] = PLACES[city];
    return { code, city, lat, lon };
  }),
);

// The same area under two names: one place, nothing to ask.
const SAME_PLACE: Partial<Record<City, City>> = {
  Virginia: "N. Virginia",
  "Silicon Valley": "N. California",
};

const fold = (s: string) => s.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

const place = (city: City): RegionPlace => ({ city, lat: PLACES[city][0], lon: PLACES[city][1] });

/** The places a region as typed can mean: none, one, or several (the user
 *  says which, as `code (City)`). A city's own name works too. */
export function regionPlaces(region: string | null | undefined): RegionPlace[] {
  const text = fold(region ?? "");
  if (!text) return [];
  const answered = /^(.*?)\s*\((.+)\)$/.exec(text);
  const code = answered ? answered[1] : text;
  let rows = CLOUD_REGIONS.filter((r) => r.code === code);
  if (answered) rows = rows.filter((r) => fold(r.city) === answered[2]);
  if (rows.length === 0) {
    const city = (Object.keys(PLACES) as City[]).find((c) => fold(c) === text);
    return city ? [place(city)] : [];
  }
  const cities = rows.map((r) => r.city as City);
  const distinct = cities.filter(
    (c, i) => cities.indexOf(c) === i && !(SAME_PLACE[c] && cities.includes(SAME_PLACE[c])),
  );
  return distinct.map(place);
}
