// The salon's approved information. The AI receptionist only answers from
// what is in this file (hours, location, parking, services, prices, policies),
// so the salon owner controls exactly what callers are told.

const salon = {
  name: 'Bella Salon',
  phone: '(555) 010-2030',
  address: '214 Maple Avenue, Springfield, IL 62704',
  landmark: "We're next to Maple Avenue Coffee, across the street from the public library.",
  parking:
    'Free parking is available in the lot behind the salon; enter from Oak Street. ' +
    "There's also two-hour street parking on Maple Avenue.",

  // 0 = Sunday ... 6 = Saturday. null = closed.
  hours: {
    0: null,
    1: { open: '10:00', close: '18:00' },
    2: { open: '09:00', close: '19:00' },
    3: { open: '09:00', close: '19:00' },
    4: { open: '09:00', close: '19:00' },
    5: { open: '09:00', close: '19:00' },
    6: { open: '09:00', close: '18:00' },
  },

  bufferMinutes: 15, // cleanup time kept free after every appointment
  slotIncrement: 30, // appointments start on the hour or half hour
  sameDayLeadMinutes: 30, // earliest same-day booking is this far from now

  policies: {
    noticeHours: 24,
    lateChangeFee: 25,
    cancellation:
      "We ask for 24 hours' notice to change or cancel. Changes made less than 24 hours " +
      'before the appointment may have a $25 late-change fee.',
    walkIn: 'We welcome walk-ins whenever a stylist is free, but booking ahead guarantees your spot.',
    sameDayBookings: true,
  },

  services: [
    { id: 'haircut', name: 'Haircut', duration: 45, price: { from: 45 } },
    { id: 'mens', name: "Men's Cut", duration: 30, price: { from: 30 } },
    { id: 'kids', name: "Kids' Cut", duration: 30, price: { from: 25 }, note: 'for ages 12 and under' },
    { id: 'blowout', name: 'Blowout', duration: 45, price: { from: 40 } },
    { id: 'color', name: 'Single-Process Color', short: 'color', duration: 90, price: { from: 85 } },
    { id: 'highlights', name: 'Highlights', duration: 120, price: { from: 120 } },
    {
      id: 'balayage',
      name: 'Balayage',
      duration: 180,
      price: { from: 180, to: 300 },
      note: 'depending on hair length and thickness',
      consultationRequired: true,
    },
    { id: 'updo', name: 'Updo / Special Occasion Style', short: 'updo', duration: 60, price: { from: 75 } },
    { id: 'consultation', name: 'Color Consultation', short: 'consultation', duration: 15, price: { free: true } },
  ],

  stylists: [
    {
      id: 'maya',
      name: 'Maya',
      title: 'Senior Stylist',
      color: '#b28a52',
      days: [2, 3, 4, 5, 6],
      services: ['haircut', 'blowout', 'color', 'highlights', 'balayage', 'updo', 'consultation'],
    },
    {
      id: 'jordan',
      name: 'Jordan',
      title: 'Stylist',
      color: '#6f8f7a',
      days: [1, 2, 4, 5, 6],
      services: ['haircut', 'mens', 'kids', 'blowout', 'updo'],
    },
    {
      id: 'priya',
      name: 'Priya',
      title: 'Color Specialist',
      color: '#8a6fa8',
      days: [1, 3, 5, 6],
      services: ['color', 'highlights', 'balayage', 'consultation', 'blowout'],
    },
    {
      id: 'alex',
      name: 'Alex',
      title: 'Barber & Stylist',
      color: '#5f7fa6',
      days: [1, 2, 3, 4, 5],
      services: ['haircut', 'mens', 'kids'],
    },
  ],
};

salon.service = (id) => salon.services.find((s) => s.id === id) || null;
salon.stylist = (id) => salon.stylists.find((s) => s.id === id) || null;

// "starts at $45", "runs $180 to $300", "is free"
salon.priceText = (svc) => {
  if (svc.price.free) return 'is free';
  if (svc.price.to) return `runs $${svc.price.from} to $${svc.price.to}`;
  return `starts at $${svc.price.from}`;
};

// Lower-case name used in the middle of a sentence ("a haircut", "a color").
salon.spokenName = (svc) => (svc.short || svc.name).toLowerCase();

module.exports = salon;
