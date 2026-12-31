// Products shown on the public home page (/support), with their pictures from the Tiffany Designs Private Limited
// store on Amazon (saved in public/home/ so the page loads nothing from Amazon). Prices change there, so the page shows
// none: each card links to the product on Amazon.
export const AMAZON_STORE = 'https://www.amazon.in/l/27943762031?ie=UTF8&marketplaceID=A21TJRUUN4KGV&me=A2NJPK6E0EOF1S';
export const amazonLink = (asin) => `https://www.amazon.in/dp/${asin}`;

export const PRODUCTS = [
  { asin: 'B0HBHWVSZP', brand: 'Rocco', room: 'Living', name: 'Walky Bar Cabinet', detail: 'Solid rubberwood top, automatic LED lights', image: '/home/walky.jpg' },
  { asin: 'B0F63S87ZG', brand: 'Rocco', room: 'Kitchen', name: 'Stellar Storage Cabinet', detail: 'Sideboard for living room, kitchen and office', image: '/home/stellar.jpg' },
  { asin: 'B0HB9TJF8B', brand: 'Rocco', room: 'Kitchen', name: 'Denzo Kitchen Storage Cabinet', detail: 'Fluted acrylic doors, adjustable shelves', image: '/home/denzo.jpg' },
  { asin: 'B0HLNYMK37', brand: 'Rocco', room: 'Living', name: 'Vento Tall Bookshelf', detail: 'Seven tiers with a soft-close cabinet', image: '/home/vento.jpg' },
  { asin: 'B0DX7CC651', brand: 'Rocco', room: 'Living', name: '360° Rotating Bookshelf', detail: 'Free-standing round bookcase', image: '/home/rotating-bookshelf.jpg' },
  { asin: 'B0D74W5G5L', brand: 'Rocco', room: 'Living', name: 'Gold LUX TV Cabinet', detail: 'Engineered wood TV unit with storage', image: '/home/gold-lux-tv.jpg' },
  { asin: 'B0GPQR868X', brand: 'Rocco', room: 'Living', name: 'Lofty Tall Storage Cabinet', detail: 'Engraved doors, soft-close hinges', image: '/home/lofty-tall.jpg' },
  { asin: 'B0DQQ23CSY', brand: 'Rocco', room: 'Entrance', name: 'Trudo Modular Shoe Cabinet', detail: 'Holds ten pairs', image: '/home/trudo-shoe.jpg' },
  { asin: 'B0H2QLYP92', brand: 'AlexDaisy', room: 'Kids', name: 'Racing Car Bed', detail: 'Toddler bed with a front bookshelf', image: '/home/racing-car-bed.jpg' },
  { asin: 'B0GZZKNVVY', brand: 'AlexDaisy', room: 'Kids', name: 'Romania 2 Door Wardrobe', detail: 'For ages 3 to 12, soft coated finish', image: '/home/romania-wardrobe.jpg' },
  { asin: 'B0CRRVN76Z', brand: 'AlexDaisy', room: 'Kids', name: 'Texas Study Table and Chair', detail: 'Height adjustable, grows with your child', image: '/home/texas-study.jpg' },
  { asin: 'B0HKD1F3K9', brand: 'AlexDaisy', room: 'Kids', name: 'Rocket Kids Bookshelf', detail: 'Four tiers in a rocket shape', image: '/home/rocket-bookshelf.jpg' },
];
