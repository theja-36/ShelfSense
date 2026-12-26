import type {
  AdIntel,
  Category,
  Channel,
  DemandIntel,
  FeedbackIntel,
  Product,
  SocialIntel,
  SourceId,
  Warehouse,
} from "./types";

// Deterministic demo catalog. Every number is modelled from a small set of anchors per product
// (saturation, virality, quality, growth) so the scoring engine has realistic, internally
// consistent inputs. Nothing here is real marketplace data — the UI labels it "Demo dataset".

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Ov = Partial<{
  stock: number;
  rating: number;
  noImages: boolean;
  noTracking: boolean;
  retail: number;
  newish: boolean;
  discount: number;
  videos: number;
}>;

// name, category, sub, cost, ship, dMin, dMax, warehouse, kg, sat, vir, q, growth%, features, overrides
type T = [string, Category, string, number, number, number, number, Warehouse, number, number, number, number, number, string[], Ov?];

const T: T[] = [
  // ---- Pet Supplies
  ["Self-Cleaning Pet Hair Remover Roller", "Pet Supplies", "Grooming", 3.4, 2.1, 3, 6, "US", 0.28, 0.32, 0.9, 0.86, 85, ["Reusable — no sticky refills", "Washable collection chamber", "Works on sofas, clothes and car seats"], { videos: 2 }],
  ["Automatic Cat Laser Toy with Motion Trigger", "Pet Supplies", "Toys", 5.8, 2.4, 4, 7, "US", 0.22, 0.24, 0.9, 0.8, 72, ["Motion-triggered auto play", "USB rechargeable", "Safe low-power beam"], { videos: 1 }],
  ["Silicone Slow-Feeder Lick Mat", "Pet Supplies", "Feeding", 1.9, 1.8, 6, 10, "US", 0.18, 0.62, 0.55, 0.88, 22, ["Suction-cup base", "Dishwasher safe", "Slows down fast eaters"]],
  ["Pet Nail Grinder with LED Light", "Pet Supplies", "Grooming", 4.7, 2.0, 6, 11, "EU", 0.15, 0.5, 0.6, 0.72, 16, ["Quiet 2-speed motor", "LED shows the quick", "USB rechargeable"]],
  ["Foldable Pet Water Bottle Dispenser", "Pet Supplies", "Travel", 2.4, 1.9, 5, 9, "US", 0.25, 0.55, 0.5, 0.8, 9, ["Leak-proof one-hand flip", "Folds flat", "BPA-free"]],
  ["Heated Orthopedic Pet Bed (Large)", "Pet Supplies", "Beds", 18.5, 6.5, 8, 12, "US", 3.2, 0.35, 0.4, 0.82, 18, ["Self-warming core", "Memory foam base", "Removable cover"], { retail: 64 }],
  ["Pet Cooling Mat Gel Pad", "Pet Supplies", "Beds", 6.9, 3.1, 7, 11, "US", 1.4, 0.45, 0.5, 0.76, 14, ["Pressure-activated gel", "No electricity", "Fold & carry"]],
  // ---- Home & Cleaning
  ["Magnetic Double-Sided Window Cleaner", "Home & Cleaning", "Cleaning", 11.2, 4.2, 4, 7, "US", 0.9, 0.3, 0.88, 0.7, 80, ["Cleans both sides at once", "Strong magnets, 3–8mm glass", "Safety rope included"], { videos: 1 }],
  ["Cordless Electric Spin Scrubber", "Home & Cleaning", "Cleaning", 13.5, 4.5, 6, 10, "US", 1.1, 0.4, 0.82, 0.78, 40, ["Five interchangeable brush heads", "Waterproof body", "Long-reach handle"], { videos: 1 }],
  ["Silicone Drain Hair Catcher (Set of 3)", "Home & Cleaning", "Bathroom", 1.2, 1.2, 6, 10, "US", 0.12, 0.5, 0.65, 0.8, 12, ["Fits standard drains", "Easy-clean silicone", "Collects hair before clogs"]],
  ["Touchless Automatic Foam Soap Dispenser", "Home & Cleaning", "Bathroom", 6.4, 2.7, 6, 10, "UK", 0.35, 0.65, 0.4, 0.72, 8, ["Infrared sensor", "USB-C rechargeable", "Adjustable foam volume"]],
  ["Carpet Stain Remover Pen & Spot Cleaner", "Home & Cleaning", "Cleaning", 2.9, 1.6, 6, 9, "US", 0.14, 0.4, 0.7, 0.66, 30, ["Lifts coffee & wine stains", "Pocket size", "Fragrance-free"]],
  ["Rechargeable Mini Vacuum for Car & Desk", "Home & Cleaning", "Cleaning", 9.8, 3.4, 6, 10, "US", 0.45, 0.7, 0.55, 0.7, 10, ["Strong suction", "HEPA filter", "USB-C charging"]],
  ["Grout & Tile Cleaning Brush Kit", "Home & Cleaning", "Cleaning", 3.1, 1.8, 6, 11, "EU", 0.3, 0.35, 0.6, 0.74, 20, ["Stiff nylon bristles", "Extendable handle", "Fits corners"]],
  // ---- Kitchen
  ["Electric Mini Garlic Chopper USB", "Kitchen Gadgets", "Prep", 4.8, 2.2, 6, 10, "US", 0.32, 0.55, 0.58, 0.8, 14, ["Press-free chopping", "Washable blades", "USB rechargeable"]],
  ["Handheld Vacuum Food Sealer", "Kitchen Gadgets", "Storage", 10.6, 3.5, 7, 11, "US", 0.5, 0.5, 0.6, 0.74, 18, ["Reusable zip bags included", "Keeps food 5× fresher", "Rechargeable"]],
  ["USB Portable Blender Bottle", "Kitchen Gadgets", "Appliance", 8.7, 3.6, 5, 9, "US", 0.55, 0.9, 0.5, 0.68, 4, ["6-blade stainless steel", "Self-clean mode", "22oz"]],
  ["Fruit Infuser Water Bottle with Time Marker", "Kitchen Gadgets", "Drinkware", 4.3, 2.6, 6, 10, "US", 0.38, 0.8, 0.45, 0.82, 3, ["Motivational time marker", "Leak-proof lid", "Removable infuser"]],
  ["Magnetic Knife Storage Strip", "Kitchen Gadgets", "Storage", 4.9, 2.9, 6, 10, "US", 0.8, 0.4, 0.3, 0.84, 6, ["No drilling required", "Strong magnet", "Oak finish"]],
  ["Collapsible Silicone Colander & Strainer", "Kitchen Gadgets", "Prep", 3.6, 2.3, 7, 11, "EU", 0.4, 0.4, 0.45, 0.82, 11, ["Folds to 3cm", "Heat-safe to 230°C", "Hang-up loop"]],
  // ---- Beauty
  ["Facial Ice Roller Massager", "Beauty & Personal Care", "Skincare Tools", 2.8, 1.7, 6, 10, "US", 0.22, 0.85, 0.7, 0.78, 6, ["Stainless steel roller", "Reduces puffiness", "Freezer-ready"]],
  ["LED Light Therapy Face Mask (7 Colours)", "Beauty & Personal Care", "Skincare Tools", 18.9, 4.9, 4, 7, "US", 0.6, 0.4, 0.82, 0.7, 46, ["7 colour modes", "Hands-free strap", "Timer auto-shutoff"], { retail: 69, videos: 2 }],
  ["Heatless Curling Rod Headband", "Beauty & Personal Care", "Hair", 2.1, 1.5, 4, 7, "US", 0.2, 0.3, 0.94, 0.88, 95, ["No heat damage", "Overnight wear", "Soft satin ribbon"], { videos: 2 }],
  ["Blackhead Remover Pore Vacuum", "Beauty & Personal Care", "Skincare Tools", 6.7, 2.4, 6, 10, "US", 0.24, 0.7, 0.78, 0.66, 12, ["5 suction levels", "4 interchangeable heads", "USB rechargeable"]],
  ["Eyebrow Stamp Shaping Kit", "Beauty & Personal Care", "Makeup", 2.2, 1.4, 7, 11, "US", 0.1, 0.55, 0.7, 0.72, 15, ["One-step brow shape", "Water-resistant", "Reusable stamp"]],
  ["Gua Sha & Jade Roller Set", "Beauty & Personal Care", "Skincare Tools", 3.5, 2.0, 7, 12, "US", 0.45, 0.85, 0.45, 0.8, 2, ["Natural stone", "Gift box", "Guide card"]],
  // ---- Fitness & Wellness
  ["Heated EMS Neck Massager", "Fitness & Wellness", "Massage", 14.3, 4.1, 6, 10, "US", 0.52, 0.4, 0.78, 0.7, 38, ["Pulse + heat", "15 intensity levels", "Foldable"], { videos: 1 }],
  ["Posture Corrector Smart Vibration Trainer", "Fitness & Wellness", "Posture", 9.9, 3.3, 7, 11, "US", 0.18, 0.5, 0.6, 0.62, 16, ["Vibrates when you slouch", "Adjustable straps", "Rechargeable"]],
  ["Resistance Band Set with Door Anchor", "Fitness & Wellness", "Training", 5.2, 2.5, 7, 11, "US", 0.7, 0.9, 0.3, 0.84, 1, ["5 resistance levels", "Door anchor", "Carry bag"]],
  ["Under-Desk Folding Treadmill", "Fitness & Wellness", "Training", 96, 29, 10, 14, "US", 18, 0.5, 0.5, 0.78, 22, ["Remote control", "Quiet motor", "Folds flat"], { retail: 299 }],
  ["Mini Percussion Massage Gun", "Fitness & Wellness", "Massage", 17.8, 4.8, 6, 10, "US", 0.65, 0.78, 0.65, 0.74, 10, ["6 speeds", "4 heads", "Quiet brushless motor"]],
  ["Silicone Pilates Ring Grip Set", "Fitness & Wellness", "Training", 4.6, 2.2, 7, 12, "EU", 0.9, 0.3, 0.3, 0.72, 12, ["Non-slip grip", "Latex-free", "Portable"], { rating: 87 }],
  // ---- Car
  ["Car Seat Gap Filler Organizer", "Car Accessories", "Organizers", 3.9, 2.0, 6, 10, "US", 0.3, 0.3, 0.7, 0.84, 38, ["Stops items falling", "Universal fit", "Easy install"], { videos: 1 }],
  ["Magnetic Car Phone Mount", "Car Accessories", "Mounts", 3.2, 1.9, 5, 9, "US", 0.2, 0.95, 0.25, 0.8, -2, ["N52 magnets", "360° rotation", "Dashboard + vent mount"]],
  ["Portable Jump Starter Power Bank 12V", "Car Accessories", "Emergency", 38, 6.5, 8, 12, "US", 0.9, 0.6, 0.45, 0.8, 14, ["1500A peak", "Built-in torch", "USB-C out"], { retail: 89 }],
  ["Car Scratch Repair Wax Pen", "Car Accessories", "Care", 1.9, 1.4, 6, 11, "US", 0.12, 0.5, 0.82, 0.58, 22, ["Fills light scratches", "Colour-matched pens", "Fast curing"], { videos: 1 }],
  ["Windshield Fog Defog Cloth", "Car Accessories", "Care", 1.4, 1.2, 6, 10, "US", 0.08, 0.35, 0.4, 0.74, 5, ["Anti-fog coating", "Reusable", "Microfibre"]],
  // ---- Tech
  ["Magnetic Wireless Power Bank 5000mAh", "Tech Accessories", "Power", 9.4, 3.2, 6, 10, "US", 0.18, 0.8, 0.55, 0.72, 9, ["Snap-on magnetic", "15W wireless", "Slim 10mm"]],
  ["Galaxy Star Projector Night Light", "Tech Accessories", "Lighting", 12.4, 3.8, 4, 7, "US", 0.8, 0.5, 0.94, 0.76, 38, ["Rotating nebula projection", "Bluetooth speaker", "Remote included"], { videos: 3 }],
  ["Mini Thermal Label Printer", "Tech Accessories", "Office", 15.2, 4.2, 7, 11, "US", 0.35, 0.4, 0.55, 0.7, 26, ["Ink-free printing", "Bluetooth app", "Multiple label sizes"]],
  ["AirTag-Compatible Wallet Tracker Card", "Tech Accessories", "Trackers", 4.4, 2.0, 6, 10, "US", 0.05, 0.4, 0.4, 0.7, 20, ["Credit-card thickness", "Works with Find My", "Rechargeable"]],
  ["Foldable 3-in-1 Wireless Charging Station", "Tech Accessories", "Power", 14.9, 4.0, 6, 10, "US", 0.55, 0.78, 0.5, 0.76, 7, ["Charges phone, watch, buds", "Folds for travel", "15W fast charge"]],
  ["AirPods Pro Style Wireless Earbuds", "Tech Accessories", "Audio", 7.8, 2.8, 6, 10, "US", 0.12, 0.95, 0.6, 0.5, 5, ["ANC", "Touch controls", "Charging case"]],
  ["Dyson-Style High-Speed Hair Dryer", "Beauty & Personal Care", "Hair", 21, 5.2, 8, 12, "US", 0.75, 0.75, 0.7, 0.55, 12, ["110,000 RPM", "Negative ions", "Magnetic nozzles"]],
  // ---- Baby & Kids
  ["Electric Baby Nail Trimmer (Safe)", "Baby & Kids", "Care", 5.4, 2.1, 6, 10, "US", 0.14, 0.45, 0.55, 0.78, 14, ["Quiet motor", "6 grinding heads", "LED light"]],
  ["Silicone Baby Feeding Set (6-piece)", "Baby & Kids", "Feeding", 6.1, 2.8, 7, 11, "UK", 0.5, 0.65, 0.3, 0.88, 5, ["BPA-free food-grade", "Suction plate", "Spoon & bib"]],
  ["Sensory Pop Fidget Board", "Baby & Kids", "Toys", 1.7, 1.5, 6, 10, "US", 0.2, 0.7, 0.8, 0.74, 8, ["Satisfying pop sound", "Travel-size", "Silicone"]],
  ["Starry Sky Baby Sleep Projector", "Baby & Kids", "Sleep", 8.9, 3.0, 7, 11, "US", 0.3, 0.35, 0.72, 0.74, 36, ["Soothing white noise", "Auto timer", "Soft glow"], { videos: 1 }],
  // ---- Outdoor
  ["Rechargeable Reusable Hand Warmer 2-Pack", "Outdoor & Travel", "Comfort", 7.4, 3.0, 6, 10, "US", 0.4, 0.3, 0.55, 0.76, 60, ["Heats in 30s", "Doubles as power bank", "Reusable"]],
  ["Neck-Hanging Portable Bladeless Fan", "Outdoor & Travel", "Cooling", 8.3, 3.1, 6, 10, "US", 0.3, 0.7, 0.55, 0.7, -4, ["Hands-free", "3 speeds", "USB rechargeable"]],
  ["Waterproof Dry Bag with Phone Pouch", "Outdoor & Travel", "Storage", 3.8, 2.2, 7, 11, "US", 0.35, 0.65, 0.25, 0.82, 4, ["IPX8 rated", "Roll-top seal", "Shoulder strap"]],
  ["Ultralight Collapsible LED Camping Lantern", "Outdoor & Travel", "Lighting", 4.5, 2.4, 6, 10, "US", 0.28, 0.55, 0.62, 0.8, 18, ["Collapses to 3cm", "3 light modes", "Rechargeable"]],
  ["Self-Defense Pepper Spray Keychain", "Outdoor & Travel", "Safety", 3.5, 2.0, 7, 11, "US", 0.1, 0.4, 0.5, 0.78, 12, ["Compact", "Quick-release", "Bright colours"]],
  ["Travel Compression Packing Cubes", "Outdoor & Travel", "Storage", 6.2, 3.1, 8, 12, "EU", 0.85, 0.85, 0.25, 0.8, 1, ["Compression zip", "Set of 6", "Breathable mesh"]],
  // ---- Home decor
  ["Sunset Projection Lamp (16 Colours)", "Home Decor & Lighting", "Lighting", 5.9, 2.6, 6, 10, "US", 0.45, 0.55, 0.95, 0.8, 40, ["Golden-hour glow", "16 colour modes", "Remote + USB"], { videos: 3 }],
  ["Levitating Moon Lamp 3D", "Home Decor & Lighting", "Lighting", 21, 5.5, 7, 11, "US", 1.4, 0.5, 0.88, 0.78, 20, ["Magnetic levitation", "3 colour temperatures", "Touch control"], { retail: 69, videos: 2 }],
  ["Colour-Changing Music-Sync LED Strip 10m", "Home Decor & Lighting", "Lighting", 6.8, 2.8, 6, 10, "US", 0.5, 0.92, 0.82, 0.72, 5, ["App + remote control", "Music sync", "Cuttable"]],
  ["Cloud Cotton LED Night Light", "Home Decor & Lighting", "Lighting", 11.5, 4.0, 4, 7, "US", 0.9, 0.28, 0.86, 0.74, 40, ["Storm & music modes", "Soft cotton", "Voice-sync"]],
  ["Wall-Mounted Floating Shelf Set (3)", "Home Decor & Lighting", "Storage", 14.8, 5.8, 8, 12, "US", 2.4, 0.6, 0.2, 0.8, 4, ["Invisible brackets", "Holds 15kg", "Oak finish"]],
  ["Smart Wi-Fi Plug 4-Pack", "Tech Accessories", "Smart Home", 8.9, 3.2, 8, 12, "US", 0.4, 0.85, 0.2, 0.78, 3, ["Alexa & Google compatible", "Energy monitoring", "Timer"], { noTracking: true }],
  ["Colour-Changing Thermal Coffee Mug", "Home Decor & Lighting", "Drinkware", 4.2, 2.3, 6, 10, "US", 0.4, 0.45, 0.85, 0.78, 30, ["Colour shifts with heat", "Double-wall insulated", "Leak-proof lid"], { stock: 0, videos: 2 }],
  ["Mini Rotating Spice Rack Organizer", "Kitchen Gadgets", "Storage", 7.2, 3.4, 7, 11, "US", 0.95, 0.45, 0.35, 0.8, 16, ["360° rotation", "Set of 12 jars", "No assembly"], { noImages: true }],
  ["Self-Stirring Auto Mug", "Kitchen Gadgets", "Drinkware", 4.9, 2.4, 4, 7, "US", 0.4, 0.3, 0.88, 0.76, 62, ["Stirs at the press of a button", "Stainless steel", "Dishwasher-safe"], { videos: 1 }],
  ["Smart Silicone Trash Bag Dispenser", "Home & Cleaning", "Organizers", 3.4, 1.8, 11, 18, "CN", 0.4, 0.3, 0.3, 0.78, 6, ["Wall-mount", "Stores 40 bags", "Easy refill"]],
  ["Anti-Snore Nasal Dilator Clips (10-pack)", "Fitness & Wellness", "Sleep", 1.6, 1.2, 12, 19, "CN", 0.05, 0.4, 0.5, 0.7, 20, ["Soft medical-grade silicone", "Discreet", "Reusable"]],
  ["Glow-in-the-Dark Dog Collar LED", "Pet Supplies", "Accessories", 2.5, 1.6, 6, 10, "US", 0.1, 0.3, 0.8, 0.78, 45, ["USB rechargeable", "3 flash modes", "Waterproof"], { videos: 1 }],
];

const SOURCES: SourceId[] = ["new_arrivals", "trending", "best_sellers", "fast_shipping", "warehouse", "highest_discount", "recently_updated", "most_wishlisted"];

const SUPPLIERS = ["Shenzhen Brightwave", "Yiwu Nordlicht", "Guangzhou Polarstar", "Ningbo Hollis Trade", "Dongguan Frostline", "Hangzhou Aurora Home", "CJ Verified US", "Shantou Peakform", "Foshan Glacier Goods"];

function channel(rng: () => number, price: number, sat: number, vir: number, opts: { ratingBase: number; reviewsScale: number; sellersScale: number; ordersScale: number; ageMonthsMax: number; days: number; availableP?: number }): Channel {
  const s2 = sat * sat;
  const reviews = Math.round(opts.reviewsScale * (0.08 + s2 * 0.92) * (0.5 + rng()));
  const orders = Math.round(opts.ordersScale * (0.1 + vir * 0.6 + sat * 0.3) * (0.4 + rng() * 1.2));
  return {
    price: Math.round(price * 100) / 100,
    rating: Math.round((opts.ratingBase + (rng() - 0.5) * 0.4) * 10) / 10,
    reviews,
    sellers: Math.max(1, Math.round(opts.sellersScale * (0.03 + s2 * 0.97) * (0.5 + rng()))),
    estDailyOrders: orders,
    monthlySales: orders * 30,
    bestseller: sat > 0.72 && rng() > 0.45,
    avgDeliveryDays: opts.days,
    ageMonths: Math.max(2, Math.round(opts.ageMonthsMax * (0.2 + sat * 0.8) * (0.6 + rng() * 0.6))),
    available: rng() < (opts.availableP ?? 0.96),
  };
}

function history(rng: () => number, base: number, growth: number, peak: number, amp: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 60; i++) {
    const trend = Math.pow(1 + growth / 100, i / 12);
    const month = (i + 0) % 12; // series ends at index 59 = current month
    const m = (month + (10 + 1 - (59 % 12))) % 12;
    const season = 1 + amp * Math.cos(((m - peak) / 12) * 2 * Math.PI);
    out.push(base * trend * season * (0.9 + rng() * 0.2));
  }
  const mx = Math.max(...out);
  return out.map((v) => Math.round((v / mx) * 100));
}

const SEASON: Record<Category, [number, number]> = {
  "Pet Supplies": [5, 0.06],
  "Home & Cleaning": [3, 0.15],
  "Kitchen Gadgets": [10, 0.15],
  "Beauty & Personal Care": [11, 0.2],
  "Fitness & Wellness": [0, 0.3],
  "Car Accessories": [5, 0.1],
  "Tech Accessories": [10, 0.2],
  "Baby & Kids": [11, 0.12],
  "Outdoor & Travel": [6, 0.35],
  "Home Decor & Lighting": [10, 0.25],
};

function social(rng: () => number, vir: number, sat: number): SocialIntel {
  const mk = (scale: number, shareBase: number) => {
    const views = Math.round(scale * (0.04 + vir * vir * 1.2) * (0.5 + rng()) * (0.6 + sat * 0.6));
    return {
      views,
      likes: Math.round(views * (0.04 + rng() * 0.05)),
      shares: Math.round(views * (shareBase * (0.4 + vir * 1.4) * (0.8 + rng() * 0.4))),
      comments: Math.round(views * (0.002 + rng() * 0.004)),
    };
  };
  return { tiktok: mk(48_000_000, 0.012), instagram: mk(18_000_000, 0.009), pinterest: mk(6_000_000, 0.006), shorts: mk(22_000_000, 0.01) };
}

function build(t: T, i: number): Product {
  const rng = mulberry32(1000 + i * 7919);
  const [name, category, sub, cost, ship, dMin, dMax, wh, kg, sat, vir, q, growth, feats, ov = {}] = t;
  const retail = ov.retail ?? Math.round(cost * (4.1 - sat * 1.0 + rng() * 0.9) + ship * 0.7) - 0.01;
  const discount = ov.discount ?? Math.round(rng() * 38);
  const previous = Math.round(cost * (1 + discount / 100) * 100) / 100;
  const [peak, amp] = SEASON[category];
  const baseVol = Math.round(1500 + 160000 * (0.1 + vir * 0.5 + sat * 0.4) * (0.4 + rng() * 0.9));
  const demand: DemandIntel = {
    monthlySearchVolume: baseVol,
    history5y: history(rng, 30 + rng() * 30, growth, peak, amp),
    regional: { US: 0.32 + rng() * 0.3, UK: 0.08 + rng() * 0.1, EU: 0.12 + rng() * 0.18, CA: 0.05 + rng() * 0.05, AU: 0.03 + rng() * 0.05 },
    peakMonth: peak,
    seasonalAmplitude: amp,
    redditMentions: Math.round(40 + rng() * 900 * (0.3 + vir)),
    youtubeSearchVolume: Math.round(baseVol * (0.2 + rng() * 0.5)),
  };
  const market = {
    amazon: channel(rng, retail * (0.95 + rng() * 0.35), sat, vir, { ratingBase: 3.8 + q * 0.9, reviewsScale: 26000, sellersScale: 70, ordersScale: 300, ageMonthsMax: 60, days: 3 }),
    aliexpress: channel(rng, cost * (1.15 + rng() * 0.4) + ship * 0.4, sat, vir, { ratingBase: 3.9 + q * 0.8, reviewsScale: 9000, sellersScale: 180, ordersScale: 1600, ageMonthsMax: 48, days: 14 }),
    tiktokShop: channel(rng, retail * (0.85 + rng() * 0.25), sat, vir, { ratingBase: 3.7 + q * 0.9, reviewsScale: 6000, sellersScale: 45, ordersScale: 900, ageMonthsMax: 24, days: 6 }),
    temu: channel(rng, cost * (0.95 + rng() * 0.4), sat, vir, { ratingBase: 3.8 + q * 0.8, reviewsScale: 12000, sellersScale: 60, ordersScale: 700, ageMonthsMax: 36, days: 9 }),
    ebay: channel(rng, retail * (0.9 + rng() * 0.3), sat, vir, { ratingBase: 3.9 + q * 0.8, reviewsScale: 1500, sellersScale: 40, ordersScale: 90, ageMonthsMax: 60, days: 5 }),
  };
  const ads: AdIntel = {
    activeAds: Math.round((10 + sat * sat * 520 * (0.4 + rng()) + vir * 60) * (ov.newish ? 0.5 : 1)),
    oldestAdDays: Math.round(8 + sat * sat * 340 * (0.4 + rng() * 0.8)),
    likes: Math.round(30_000 * (0.2 + vir * 3) * (0.5 + rng())),
    shares: Math.round(6_000 * (0.2 + vir * 3) * (0.5 + rng())),
    comments: Math.round(2_500 * (0.2 + vir * 3) * (0.5 + rng())),
    videoViews: Math.round(1_800_000 * (0.1 + vir * 3) * (0.5 + rng())),
    ctrEstimate: Math.round((0.006 + vir * 0.022 * (0.7 + rng() * 0.6)) * 10000) / 10000,
    channels: { googleShopping: Math.round(sat * sat * 60 * (0.4 + rng())), metaAds: Math.round(sat * sat * 280 * (0.4 + rng())), tiktokAds: Math.round(sat * sat * 200 * (0.4 + rng())), pinterest: Math.round(sat * sat * 40 * (0.4 + rng())) },
  };
  const feedback: FeedbackIntel = {
    complaintRatio: Math.round((0.015 + (1 - q) * 0.2 * (0.7 + rng() * 0.6)) * 1000) / 1000,
    refundMentionRate: Math.round((0.006 + (1 - q) * 0.08 * (0.7 + rng() * 0.6)) * 1000) / 1000,
    qualityPositiveRate: Math.min(0.97, Math.round((0.45 + q * 0.5 + (rng() - 0.5) * 0.08) * 100) / 100),
    topComplaints: q < 0.72 ? ["Battery life shorter than advertised", "Instructions unclear"] : q < 0.82 ? ["Packaging arrived scuffed"] : [],
  };
  const sources = new Set<SourceId>();
  if (growth > 25) sources.add("trending");
  if (sat > 0.7) sources.add("best_sellers");
  if (dMax <= 9) sources.add("fast_shipping");
  if (wh !== "CN") sources.add("warehouse");
  if (discount >= 20) sources.add("highest_discount");
  if (rng() > 0.55) sources.add("new_arrivals");
  if (rng() > 0.6) sources.add("recently_updated");
  if (vir > 0.7 && rng() > 0.4) sources.add("most_wishlisted");
  if (!sources.size) sources.add(SOURCES[Math.floor(rng() * SOURCES.length)]);

  const stock = ov.stock ?? Math.round(120 + rng() * 14000);
  const sku = `CJ${String(2600000 + i * 137).padStart(7, "0")}`;
  const color = (n: number) => ["Black", "White", "Pink", "Blue", "Grey", "Green"].slice(0, n);
  return {
    id: `p${String(i + 1).padStart(3, "0")}`,
    sku,
    title: name,
    description: `${name}. ${feats.join(". ")}. Package includes: 1 × ${name.split(" ").slice(0, 3).join(" ")}, 1 × user manual. Material: ABS / silicone / stainless steel (varies by model). Please allow 1–3 cm measurement error.`,
    category,
    subcategory: sub,
    features: feats,
    images: ov.noImages ? [] : Array.from({ length: 3 + Math.floor(rng() * 5) }, (_, k) => `demo://${sku}/${k}`),
    videos: ov.videos ?? (rng() > 0.7 ? 1 : 0),
    variants: color(2 + Math.floor(rng() * 3)).map((c, k) => ({ sku: `${sku}-${k + 1}`, label: c, stock: Math.round(stock / 3), cost: Math.round((cost + k * 0.2) * 100) / 100 })),
    supplier: SUPPLIERS[(i * 5 + 3) % SUPPLIERS.length],
    supplierRating: ov.rating ?? Math.round((91 + rng() * 8) * 10) / 10,
    supplierYears: 1 + Math.floor(rng() * 9),
    warehouse: wh,
    inventory: stock,
    cost,
    previousPrice: previous,
    discountPct: discount,
    shippingCost: ship,
    shippingDaysMin: dMin,
    shippingDaysMax: dMax,
    hasTracking: !ov.noTracking,
    weightKg: kg,
    dimensionsCm: [Math.round(6 + rng() * 22), Math.round(4 + rng() * 14), Math.round(2 + rng() * 10)],
    listedCount: Math.round(10 + sat * 900 * (0.4 + rng())),
    createdDaysAgo: Math.round(rng() * 240),
    updatedDaysAgo: Math.round(rng() * 21),
    wishlisted: Math.round(vir * 4200 * (0.3 + rng())),
    sources: [...sources],
    market,
    ads,
    demand,
    social: social(rng, vir, sat),
    feedback,
    provenance: "demo",
  };
}

export const CATALOG: Product[] = T.map(build);
export const ALL_SOURCES: { id: SourceId; label: string; hint: string }[] = [
  { id: "new_arrivals", label: "New Arrivals", hint: "Listed by the supplier in the last 30 days" },
  { id: "trending", label: "Trending", hint: "Fastest-growing listing + search momentum" },
  { id: "best_sellers", label: "Best Sellers", hint: "Highest supplier order volume" },
  { id: "fast_shipping", label: "Fast Shipping", hint: "≤ 9 day delivery" },
  { id: "warehouse", label: "Local Warehouses", hint: "US · UK · EU stock" },
  { id: "highest_discount", label: "Highest Discount", hint: "Largest price drops" },
  { id: "recently_updated", label: "Recently Updated", hint: "Fresh stock or price change" },
  { id: "most_wishlisted", label: "Most Wishlisted", hint: "Supplier favourites, where exposed" },
];
