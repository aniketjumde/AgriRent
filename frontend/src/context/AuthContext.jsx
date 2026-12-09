import React, { createContext, useState, useEffect, useContext } from 'react';

const AuthContext = createContext();

// Use the same-origin /api path by default so Vite's proxy can reach Django
// without browser code depending on localhost. Set VITE_API_BASE_URL only when
// the API is intentionally hosted at a separate browser-reachable origin.
const BACKEND_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

const getSafeStorageItem = (key, fallback = null) => {
  try {
    return localStorage.getItem(key) || fallback;
  } catch (e) {
    console.warn("Storage access restricted:", e);
    return fallback;
  }
};

const setSafeStorageItem = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.warn("Storage writing restricted:", e);
  }
};

const removeSafeStorageItem = (key) => {
  try {
    localStorage.removeItem(key);
  } catch (e) {
    console.warn("Storage deletion restricted:", e);
  }
};

const EQUIPMENT_IMAGE_BY_CATEGORY = {
  Tractor: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600",
  Harvester: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600",
  Rotavator: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600",
  Seeder: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600",
  Sprayer: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600",
  "Crop Protection Equipment": "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600",
  "Other Agricultural Machinery": "https://images.unsplash.com/photo-1589923188900-85dae523342b?auto=format&fit=crop&q=80&w=600"
};

const normalizeEquipmentApproval = (equipment = []) => {
  if (!Array.isArray(equipment)) return [];
  return equipment.map(item => {
    const approvalStatus = ['Pending', 'Approved', 'Rejected'].includes(item.approval_status)
      ? item.approval_status
      : (item.is_verified ? 'Approved' : (item.rejection_reason ? 'Rejected' : 'Pending'));
    return {
      ...item,
      approval_status: approvalStatus,
      rejection_reason: approvalStatus === 'Rejected' ? (item.rejection_reason || '') : '',
      is_verified: approvalStatus === 'Approved'
    };
  });
};

// --- CLIENT-SIDE MOCK DATABASE FAILOVER ---

const getMockDB = () => {
  let db = null;
  try {
    const dbStr = localStorage.getItem('agrirent_mock_db');
    if (dbStr) {
      db = JSON.parse(dbStr);
    }
  } catch (e) {
    console.error("Failed to read mock db:", e);
  }

  // Generate default mock users if not present
  const mockUsers = [
    { id: 1, username: 'farmer', role: 'Farmer', email: 'farmer@agrirent.com', phone_number: '+919876543211', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 2, username: 'owner', role: 'Owner', email: 'owner@agrirent.com', phone_number: '+919876543212', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 3, username: 'admin', role: 'Admin', email: 'admin@agrirent.com', phone_number: '+919876543210', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 4, username: 'operator', role: 'Operator', email: 'operator@agrirent.com', phone_number: '+919876543213', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
  ];

  for (let i = 1; i <= 20; i++) {
    mockUsers.push({
      id: 10 + i,
      username: `farmer${i}`,
      role: 'Farmer',
      email: `farmer${i}@agrirent.com`,
      phone_number: `+9198765432${10 + i}`,
      is_verified: true,
      otp_code: '123456',
      password: 'Demo@AgriRent2026'
    });
  }

  // Generate 10 Owners
  for (let i = 1; i <= 10; i++) {
    mockUsers.push({
      id: 30 + i,
      username: `owner${i}`,
      role: 'Owner',
      email: `owner${i}@agrirent.com`,
      phone_number: `+9198765433${10 + i}`,
      is_verified: true,
      otp_code: '123456',
      password: 'Demo@AgriRent2026'
    });
  }

  // 15 Pune Demo Accounts (5 Farmers, 5 Operators, 5 Owners)
  const puneDemoAccounts = [
    // Farmers
    { id: 11, username: 'farmer_suresh', role: 'Farmer', email: 'farmer.suresh@agrirent.demo', phone_number: '+919822011001', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 12, username: 'farmer_anita', role: 'Farmer', email: 'farmer.anita@agrirent.demo', phone_number: '+919822011002', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 13, username: 'farmer_vikram', role: 'Farmer', email: 'farmer.vikram@agrirent.demo', phone_number: '+919822011003', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 14, username: 'farmer_priya', role: 'Farmer', email: 'farmer.priya@agrirent.demo', phone_number: '+919822011004', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 15, username: 'farmer_ramesh', role: 'Farmer', email: 'farmer.ramesh@agrirent.demo', phone_number: '+919822011005', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    // Operators
    { id: 21, username: 'operator_rajesh', role: 'Operator', email: 'operator.rajesh@agrirent.demo', phone_number: '+919822022001', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 22, username: 'operator_sunil', role: 'Operator', email: 'operator.sunil@agrirent.demo', phone_number: '+919822022002', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 23, username: 'operator_amit', role: 'Operator', email: 'operator.amit@agrirent.demo', phone_number: '+919822022003', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 24, username: 'operator_ganesh', role: 'Operator', email: 'operator.ganesh@agrirent.demo', phone_number: '+919822022004', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 25, username: 'operator_sachin', role: 'Operator', email: 'operator.sachin@agrirent.demo', phone_number: '+919822022005', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    // Owners
    { id: 31, username: 'owner_balasaheb', role: 'Owner', email: 'owner.balasaheb@agrirent.demo', phone_number: '+919822033001', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 32, username: 'owner_kavita', role: 'Owner', email: 'owner.kavita@agrirent.demo', phone_number: '+919822033002', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 33, username: 'owner_dattatray', role: 'Owner', email: 'owner.dattatray@agrirent.demo', phone_number: '+919822033003', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 34, username: 'owner_meena', role: 'Owner', email: 'owner.meena@agrirent.demo', phone_number: '+919822033004', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' },
    { id: 35, username: 'owner_sanjay', role: 'Owner', email: 'owner.sanjay@agrirent.demo', phone_number: '+919822033005', is_verified: true, otp_code: '123456', password: 'Demo@AgriRent2026' }
  ];

  puneDemoAccounts.forEach(acc => {
    if (!mockUsers.find(u => u.username === acc.username)) {
      mockUsers.push(acc);
    }
  });

  if (db && db.users && Array.isArray(db.users)) {
    db.equipment = normalizeEquipmentApproval(db.equipment);
    db.bookings = Array.isArray(db.bookings) ? db.bookings : [];
    db.payment_transactions = Array.isArray(db.payment_transactions) ? db.payment_transactions : [];
    db.bookings.forEach(booking => {
      const simulatedPayment = String(booking.razorpay_payment_id || '').startsWith('mock_pay_');
      booking.escrow_status = 'N/A';
      if (simulatedPayment && ['Captured', 'Refund Pending', 'Refunded'].includes(booking.payment_status)) {
        booking.payment_status = 'Simulated';
        booking.paid_at = null;
      }
    });
    db.payment_transactions.forEach(payment => {
      const isMockPayment = String(payment.razorpay_order_id || '').startsWith('order_mock_') ||
        String(payment.razorpay_order_id || '').startsWith('order_test_') ||
        String(payment.razorpay_payment_id || '').startsWith('mock_pay_');
      if (isMockPayment && ['Captured', 'Refund Pending', 'Refunded'].includes(payment.status)) {
        payment.status = 'Simulated';
        payment.refund_id = null;
        payment.refund_amount = 0;
        payment.error_description = 'Local demo only; no payment-provider capture or refund occurred.';
      }
    });
    // Synchronize passwords and demo accounts in existing localStorage DB
    puneDemoAccounts.forEach(acc => {
      const existing = db.users.find(u => (u.email && u.email.toLowerCase() === acc.email.toLowerCase()) || u.username === acc.username);
      if (existing) {
        existing.password = acc.password;
        existing.is_verified = true;
        existing.is_email_verified = true;
      } else {
        db.users.push(acc);
      }
    });

    ['farmer@agrirent.com', 'owner@agrirent.com', 'admin@agrirent.com', 'operator@agrirent.com'].forEach(email => {
      const existing = db.users.find(u => u.email === email);
      if (existing) {
        existing.password = 'Demo@AgriRent2026';
        existing.is_verified = true;
      }
    });

    try {
      localStorage.setItem('agrirent_mock_db', JSON.stringify(db));
    } catch (e) {
      console.warn("Storage writing restricted:", e);
    }
    return db;
  }

  const categories = ['Tractor', 'Harvester', 'Rotavator', 'Seeder', 'Sprayer', 'Crop Protection Equipment'];
  const titles = {
    Tractor: ["John Deere 5050D", "Mahindra Arjun 555", "Sonalika Tiger DI 60", "New Holland 3630", "Kubota MU5501", "Massey Ferguson 241", "Eicher 380", "Swaraj 744 XT", "Powertrac Euro 50", "John Deere 5310"],
    Harvester: ["Kubota Harvester DC-68G", "Kartar Combine 4000", "Preet Combine 982", "Class Crop Tiger 30", "John Deere W70", "Dasmesh 9100 Harvester", "Kubota Harvester DC-93", "Swaraj Combine Harvester"],
    Rotavator: ["Sonalika Rotavator 6 Feet", "Maschio Gaspardo Rotavator", "Fieldking Gold Rotavator", "Mahindra Gyrovator", "Shaktiman Challenger", "Lancer Rotavator", "Garud Rotavator"],
    Seeder: ["Mahindra Seeder Machine", "Sonalika Multi Crop Planter", "Fieldking Seed Drill", "Khedut Seed Drill", "Landforce Happy Seeder"],
    Sprayer: ["Stihl Power Sprayer SG-20", "Aspee Hitech Sprayer", "Neptune Knapsack Sprayer", "Stihl SG-80", "Balwaan Battery Sprayer"],
    "Crop Protection Equipment": ["Falcon Crop Protection Mesh", "Kisankraft Weed Cutter", "Aspee Fogging Machine", "Stihl Weed Sprayer"]
  };

  const locations = [
    { address: "Coimbatore, Tamil Nadu", lat: 11.0168, lng: 76.9558 },
    { address: "Saravanampatti, Coimbatore", lat: 11.03, lng: 76.97 },
    { address: "Sundarapuram, Coimbatore", lat: 10.97, lng: 76.93 },
    { address: "Tiruppur, Tamil Nadu", lat: 11.1271, lng: 77.3418 },
    { address: "Salem, Tamil Nadu", lat: 11.6643, lng: 78.146 },
    { address: "Pollachi, Coimbatore", lat: 10.6588, lng: 77.0102 },
    { address: "Peelamedu, Coimbatore", lat: 11.02, lng: 77.00 },
    { address: "Thudiyalur, Coimbatore", lat: 11.0792, lng: 76.9405 },
    { address: "Mettupalayam, Coimbatore", lat: 11.3008, lng: 76.9367 },
  ];

  // Generate 50 Equipment Listings
  const mockEquipment = [];
  
  // Pune Specific Machine Owner Listings
  const puneEquipmentListings = [
    {
      id: 131,
      title: "John Deere 5310 PowerTech 55HP Tractor",
      category: "Tractor",
      description: "High-torque 55 HP utility tractor with 4WD, power steering, and heavy hydraulic lift for deep soil inversion and tilling.",
      rental_price_per_hour: 850.00,
      latitude: 18.5912,
      longitude: 73.7389,
      address: "Phase 1 Agro Hub, Hinjawadi, Pune, Maharashtra 411057",
      owner_username: "owner_balasaheb",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 132,
      title: "Shaktiman Semi-Champion Rotavator 7 Feet",
      category: "Rotavator",
      description: "Boron steel blades, multi-speed gearbox, excellent soil pulverized seedbed preparation in a single pass.",
      rental_price_per_hour: 450.00,
      latitude: 18.5925,
      longitude: 73.7350,
      address: "Maan Village Road, Hinjawadi, Pune, Maharashtra 411057",
      owner_username: "owner_balasaheb",
      image_url: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 133,
      title: "Kubota DC-68G Multi-Crop Combine Harvester",
      category: "Harvester",
      description: "Paddy and soybean combine harvester with high ground clearance, grain tank capacity of 1200L, and rapid straw separation.",
      rental_price_per_hour: 2200.00,
      latitude: 18.5987,
      longitude: 73.7656,
      address: "Datta Mandir Road, Wakad, Pune, Maharashtra 411057",
      owner_username: "owner_kavita",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 134,
      title: "Lemken Opal 090 3-Furrow Hydraulic Reversible Plough",
      category: "Plough",
      description: "Heavy duty reversible disc plough for breaking hardpan soil layers up to 14 inches deep.",
      rental_price_per_hour: 500.00,
      latitude: 18.6010,
      longitude: 73.7620,
      address: "Kaspate Vasti, Wakad, Pune, Maharashtra 411057",
      owner_username: "owner_kavita",
      image_url: "https://images.unsplash.com/photo-1592878904946-b3cd8ae243d0?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 135,
      title: "National Agro Multi-Crop Precision Seed Drill",
      category: "Seed Drill",
      description: "11-tyne automated seed and fertilizer drill with adjustable depth wheels and seed metering mechanisms.",
      rental_price_per_hour: 480.00,
      latitude: 18.5590,
      longitude: 73.7868,
      address: "Baner Hill Road, Baner, Pune, Maharashtra 411045",
      owner_username: "owner_dattatray",
      image_url: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 136,
      title: "Mahindra Spring Loaded 9-Tyne Cultivator",
      category: "Cultivator",
      description: "Durable carbon spring tynes designed for aerating soil, weed uprooting, and seedbed levelling.",
      rental_price_per_hour: 400.00,
      latitude: 18.5550,
      longitude: 73.7910,
      address: "Pan Card Club Road, Baner, Pune, Maharashtra 411045",
      owner_username: "owner_dattatray",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 137,
      title: "Mahindra Arjun Novo 605 DI-i 60HP Tractor",
      category: "Tractor",
      description: "Heavy-duty 60 HP tractor fitted with front ballast weights and high lift capacity for sugar cane transport.",
      rental_price_per_hour: 950.00,
      latitude: 18.5089,
      longitude: 73.9259,
      address: "Saswad Road Farm Gate, Hadapsar, Pune, Maharashtra 411028",
      owner_username: "owner_meena",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 138,
      title: "Aspee Tractor-Mounted Boom Sprayer 600L",
      category: "Sprayer",
      description: "High pressure mist sprayer with 12m folding boom and stainless steel chemical resistant nozzles.",
      rental_price_per_hour: 600.00,
      latitude: 18.5120,
      longitude: 73.9300,
      address: "Manjari Farm Road, Hadapsar, Pune, Maharashtra 411028",
      owner_username: "owner_meena",
      image_url: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 139,
      title: "Kartar 4000 Self-Propelled Combine Harvester",
      category: "Harvester",
      description: "Heavy duty combine harvester suitable for wheat, soybean, gram, and mustard harvesting with air-conditioned cabin.",
      rental_price_per_hour: 2400.00,
      latitude: 18.5808,
      longitude: 73.9787,
      address: "Nagar Road Agricultural Yard, Wagholi, Pune, Maharashtra 412207",
      owner_username: "owner_sanjay",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 140,
      title: "Fieldking Heavy-Duty Rotary Tiller 6 Feet",
      category: "Rotavator",
      description: "Multi-speed side gear drive rotary tiller for heavy black clay soils of eastern Pune.",
      rental_price_per_hour: 460.00,
      latitude: 18.5830,
      longitude: 73.9750,
      address: "Bakori Road, Wagholi, Pune, Maharashtra 412207",
      owner_username: "owner_sanjay",
      image_url: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600"
    }
  ];

  puneEquipmentListings.forEach(item => {
    const owner = mockUsers.find(u => u.username === item.owner_username) || mockUsers[1];
    mockEquipment.push({
      id: item.id,
      title: item.title,
      category: item.category,
      description: item.description,
      rental_price_per_hour: item.rental_price_per_hour,
      location_latitude: item.latitude,
      location_longitude: item.longitude,
      address: item.address,
      owner: owner.id,
      owner_name: owner.username,
      owner_phone: owner.phone_number,
      image_url: item.image_url,
      is_available: true,
      is_verified: true,
      reviews: [
        { id: 1, author_name: "Suresh Patil", rating: 5, comment: "Top quality machinery in Pune area.", created_at: "2026-06-14T10:00:00.000Z" }
      ],
      created_at: new Date(2026, 5, 1).toISOString()
    });
  });

  const baseListings = [
    // Tractor (8)
    {
      id: 1,
      title: "John Deere 5050D Tractor",
      category: "Tractor",
      description: "50 HP heavy-duty tractor, ideal for tilling, ploughing, and heavy carting.",
      rental_price_per_hour: 1500.00,
      latitude: 11.0168,
      longitude: 76.9558,
      address: "Coimbatore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 2,
      title: "Mahindra Arjun Novo 605 Tractor",
      category: "Tractor",
      description: "57 HP advanced tractor with precision hydraulics. Ideal for heavy load cultivation.",
      rental_price_per_hour: 1600.00,
      latitude: 11.3410,
      longitude: 77.7172,
      address: "Erode, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 3,
      title: "Kubota MU4501 Tractor",
      category: "Tractor",
      description: "45 HP Japanese technology engine, environment friendly, low noise level and highly durable.",
      rental_price_per_hour: 1400.00,
      latitude: 11.6643,
      longitude: 78.1460,
      address: "Salem, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 4,
      title: "Sonalika Tiger 50 Tractor",
      category: "Tractor",
      description: "52 HP European-designed tractor with spacious operator platform and high torque.",
      rental_price_per_hour: 1450.00,
      latitude: 11.2189,
      longitude: 78.1672,
      address: "Namakkal, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 5,
      title: "Swaraj 744 XT Tractor",
      category: "Tractor",
      description: "48 HP robust tractor, legendary Swaraj design, extremely durable for multi-crop utility.",
      rental_price_per_hour: 1350.00,
      latitude: 11.1085,
      longitude: 77.3411,
      address: "Tiruppur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 6,
      title: "New Holland 3630 TX Tractor",
      category: "Tractor",
      description: "55 HP powerful tractor with double clutch, perfect for deep ploughing and harvesting auxiliary.",
      rental_price_per_hour: 1550.00,
      latitude: 10.9601,
      longitude: 78.0766,
      address: "Karur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 7,
      title: "TAFE 5900 DI Tractor",
      category: "Tractor",
      description: "56 HP tractor, built for long-duration operation and heavy trailer haulage in rural farms.",
      rental_price_per_hour: 1500.00,
      latitude: 11.7480,
      longitude: 79.7714,
      address: "Cuddalore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 8,
      title: "VST Shakti MT270 Tractor",
      category: "Tractor",
      description: "27 HP compact mini tractor, ideal for orchards, vineyard inter-cultivation, and small fields.",
      rental_price_per_hour: 950.00,
      latitude: 11.9398,
      longitude: 79.4897,
      address: "Villupuram, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600"
    },
    // Harvester (5)
    {
      id: 9,
      title: "Kubota Harvester DC-68G",
      category: "Harvester",
      description: "Premium combine harvester, Japanese engineered for smooth rice and grain cutting.",
      rental_price_per_hour: 2200.00,
      latitude: 11.0168,
      longitude: 76.9558,
      address: "Coimbatore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 10,
      title: "John Deere W70 Harvester",
      category: "Harvester",
      description: "Multi-crop combine harvester with self-propelled drive, high grain purity, and minimal losses.",
      rental_price_per_hour: 2400.00,
      latitude: 11.3410,
      longitude: 77.7172,
      address: "Erode, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 11,
      title: "Mahindra Arjun Combine Harvester",
      category: "Harvester",
      description: "Highly durable field harvester for wheat, paddy, and soy crops, low operating costs.",
      rental_price_per_hour: 2300.00,
      latitude: 11.6643,
      longitude: 78.1460,
      address: "Salem, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 12,
      title: "Sonalika Challenger Harvester",
      category: "Harvester",
      description: "Engineered for high moisture crops, equipped with large straw walkers for grain separation.",
      rental_price_per_hour: 2150.00,
      latitude: 11.2189,
      longitude: 78.1672,
      address: "Namakkal, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 13,
      title: "New Holland TC5.30 Harvester",
      category: "Harvester",
      description: "5-walker combine harvester with rotary separator technology, maximum harvest efficiency.",
      rental_price_per_hour: 2500.00,
      latitude: 11.1085,
      longitude: 77.3411,
      address: "Tiruppur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600"
    },
    // Rotavator (4)
    {
      id: 14,
      title: "Sonalika Rotavator 6 Feet",
      category: "Rotavator",
      description: "Heavy duty tilling rotavator, prepares seedbeds in a single pass with multi-speed gearboxes.",
      rental_price_per_hour: 900.00,
      latitude: 11.0168,
      longitude: 76.9558,
      address: "Coimbatore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 15,
      title: "Mahindra Gyrovator ZXX",
      category: "Rotavator",
      description: "Sturdy rotary tiller for secondary soil tillage, breaks up tough soil clods efficiently.",
      rental_price_per_hour: 850.00,
      latitude: 11.3410,
      longitude: 77.7172,
      address: "Erode, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 16,
      title: "Swaraj Gyrovator SLX",
      category: "Rotavator",
      description: "Specially designed for wet puddling and dry land operations in medium to heavy soils.",
      rental_price_per_hour: 880.00,
      latitude: 11.6643,
      longitude: 78.1460,
      address: "Salem, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 17,
      title: "Kubota Rotary Tiller",
      category: "Rotavator",
      description: "Japanese standard tiller, operates smoothly behind 40-55 HP tractors, long-lasting blades.",
      rental_price_per_hour: 950.00,
      latitude: 11.2189,
      longitude: 78.1672,
      address: "Namakkal, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600"
    },
    // Seeder (4)
    {
      id: 18,
      title: "Mahindra Seeder Machine",
      category: "Seeder",
      description: "Automatic seed drilling machine. Ensures uniform sowing depth and optimal crop yield.",
      rental_price_per_hour: 750.00,
      latitude: 11.1085,
      longitude: 77.3411,
      address: "Tiruppur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 19,
      title: "John Deere Seed Drill",
      category: "Seeder",
      description: "Precision mechanical seed drill, handles multiple grain sizes with automatic soil covers.",
      rental_price_per_hour: 800.00,
      latitude: 10.9601,
      longitude: 78.0766,
      address: "Karur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 20,
      title: "Sonalika Super Seeder",
      category: "Seeder",
      description: "Super seeder for paddy residue management and direct wheat sowing in one single operation.",
      rental_price_per_hour: 850.00,
      latitude: 11.7480,
      longitude: 79.7714,
      address: "Cuddalore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 21,
      title: "Swaraj Pneumatic Planter",
      category: "Seeder",
      description: "Vacuum-based precision planter for maize, cotton, and oilseeds, guarantees seed spacing.",
      rental_price_per_hour: 900.00,
      latitude: 11.9398,
      longitude: 79.4897,
      address: "Villupuram, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600"
    },
    // Sprayer (4)
    {
      id: 22,
      title: "Stihl Power Sprayer SG-20",
      category: "Sprayer",
      description: "Backpack motor sprayer for quick pesticide and liquid fertilizer spraying.",
      rental_price_per_hour: 350.00,
      latitude: 11.6643,
      longitude: 78.1460,
      address: "Salem, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 23,
      title: "Mahindra Tractor Mounted Sprayer",
      category: "Sprayer",
      description: "Tractor PTO-driven sprayer with 400-litre tank capacity, ideal for cotton and sugarcane.",
      rental_price_per_hour: 550.00,
      latitude: 11.0168,
      longitude: 76.9558,
      address: "Coimbatore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 24,
      title: "VST Shakti Orchard Sprayer",
      category: "Sprayer",
      description: "Compact crop sprayer, designed for narrow orchards, vineyards, and plantations.",
      rental_price_per_hour: 450.00,
      latitude: 11.3410,
      longitude: 77.7172,
      address: "Erode, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 25,
      title: "Escorts Power Sprayer",
      category: "Sprayer",
      description: "2-stroke engine high-pressure sprayer, adjustable nozzle and extended spray range.",
      rental_price_per_hour: 380.00,
      latitude: 11.6643,
      longitude: 78.1460,
      address: "Salem, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600"
    },
    // Crop Protection Equipment (5)
    {
      id: 26,
      title: "Sonalika Crop Shield Boom Sprayer",
      category: "Crop Protection Equipment",
      description: "Hydraulic boom sprayer with drift-free nozzles for wide coverage chemical application.",
      rental_price_per_hour: 600.00,
      latitude: 11.2189,
      longitude: 78.1672,
      address: "Namakkal, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 27,
      title: "Mahindra Crop Protection Blower",
      category: "Crop Protection Equipment",
      description: "High velocity dusting blower for powder fungicides, designed for vineyards and tall crops.",
      rental_price_per_hour: 580.00,
      latitude: 11.1085,
      longitude: 77.3411,
      address: "Tiruppur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 28,
      title: "Kubota Insecticide Sprayer",
      category: "Crop Protection Equipment",
      description: "Quiet motor sprayer, ultra-low volume nozzle technology for pest eradication.",
      rental_price_per_hour: 550.00,
      latitude: 10.9601,
      longitude: 78.0766,
      address: "Karur, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 29,
      title: "New Holland Crop Protection Shield",
      category: "Crop Protection Equipment",
      description: "Semi-automatic duster, optimized for biological pest control distributions.",
      rental_price_per_hour: 650.00,
      latitude: 11.7480,
      longitude: 79.7714,
      address: "Cuddalore, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600"
    },
    {
      id: 30,
      title: "TAFE Crop Safeguard Duster",
      category: "Crop Protection Equipment",
      description: "High output mist blower with ergonomic backpack straps, ideal for hilly turmeric farms.",
      rental_price_per_hour: 480.00,
      latitude: 11.9398,
      longitude: 79.4897,
      address: "Villupuram, Tamil Nadu",
      image_url: "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600"
    }
  ];

  baseListings.forEach((item, index) => {
    // Map to owner users from mockUsers list
    const ownerIndex = index % 10 === 0 ? 1 : 3 + (index % 10);
    const owner = mockUsers[ownerIndex] || mockUsers[1];
    
    mockEquipment.push({
      id: item.id,
      title: item.title,
      category: item.category,
      description: item.description,
      rental_price_per_hour: item.rental_price_per_hour,
      location_latitude: item.latitude,
      location_longitude: item.longitude,
      address: item.address,
      owner: owner.id,
      owner_name: owner.username,
      owner_phone: owner.phone_number,
      image_url: item.image_url,
      is_available: index % 6 !== 0,
      is_verified: true,
      reviews: [
        { id: 1, author_name: "Raju M.", rating: 4 + (index % 2), comment: "Decent performance, very helpful owner.", created_at: "2026-06-14T10:00:00.000Z" }
      ],
      created_at: new Date(2026, 5, 5 + (index % 10)).toISOString()
    });
  });

  // Generate 100 Booking Records
  const mockBookings = [
    {
      id: 1,
      equipment: 1,
      equipment_details: {
        id: 1,
        title: "John Deere 5050D Tractor",
        category: "Tractor",
        rental_price_per_hour: 1500.00,
        owner: 2,
        owner_name: "owner"
      },
      farmer: 1,
      farmer_name: "farmer",
      start_date: "2026-06-20T09:00:00.000Z",
      end_date: "2026-06-23T18:00:00.000Z",
      status: "Pending",
      total_cost: 4500.00,
      delivery_option: "Pickup",
      notes: "Need tractor early in the morning for paddy field preparation.",
      created_at: "2026-06-18T10:00:00.000Z"
    }
  ];

  const statuses = ['Completed', 'Completed', 'Completed', 'Completed', 'Approved', 'In Progress', 'Rejected', 'Completed'];
  for (let i = 2; i <= 100; i++) {
    const equip = mockEquipment[i % mockEquipment.length];
    
    const farmerIndex = 3 + 10 + (i % 20);
    const farmer = mockUsers[farmerIndex];
    
    const days = 1 + (i % 5);
    const start_date = new Date(2026, 5, 1 + (i % 15));
    const end_date = new Date(start_date);
    end_date.setDate(start_date.getDate() + days);
    
    const cost = parseFloat(equip.rental_price_per_hour) * days;
    const status = statuses[i % statuses.length];

    mockBookings.push({
      id: i,
      equipment: equip.id,
      equipment_details: {
        id: equip.id,
        title: equip.title,
        category: equip.category,
        rental_price_per_hour: equip.rental_price_per_hour,
        owner: equip.owner,
        owner_name: equip.owner_name,
        image_url: equip.image_url
      },
      farmer: farmer.id,
      farmer_name: farmer.username,
      start_date: start_date.toISOString(),
      end_date: end_date.toISOString(),
      status,
      total_cost: cost,
      delivery_option: i % 2 === 0 ? 'Pickup' : 'Delivery',
      notes: "Seeded presentation record.",
      created_at: new Date(start_date.getTime() - 24 * 3600000).toISOString()
    });
  }

  const defaultOperatorProfile = {
    id: 1,
    user_id: 4,
    username: 'operator',
    full_name: 'Ramesh Kumar',
    phone: '+919876543213',
    experience_years: 6,
    skills: ['Tractor Operation', 'Harvester Operation', 'Rotary Tillage', 'Paddy Puddling'],
    supported_machinery: ['Tractor', 'Harvester', 'Rotavator', 'Seeder', 'Sprayer'],
    service_area: 'Coimbatore & Tiruppur Rural',
    service_radius_km: 35.0,
    current_latitude: 11.0250,
    current_longitude: 76.9620,
    working_hours: '06:00 AM - 07:30 PM',
    is_available: true,
    current_work_status: 'Available',
    verification_status: 'Verified',
    verification_notes: 'All licenses and KYC verified by admin.',
    license_number: 'DL-TN-38-20180092',
    document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
    hourly_compensation_rate: 280.00,
    total_jobs_completed: 14,
    reliability_score: 4.9,
    aadhaar_kyc_status: 'Verified'
  };

  const defaultAssignments = [
    {
      id: 1,
      booking: 1,
      booking_id: 1,
      operator: 1,
      operator_name: 'Ramesh Kumar',
      operator_username: 'operator',
      operator_phone: '+919876543213',
      operator_rating: 4.9,
      status: 'REQUESTED',
      compensation_amount: 850.00,
      pickup_latitude: 11.0168,
      pickup_longitude: 76.9558,
      pickup_address: 'Coimbatore, Tamil Nadu',
      destination_latitude: 10.9850,
      destination_longitude: 76.9750,
      destination_address: 'Farmer Field, Pollachi Road, Coimbatore',
      current_operator_lat: 11.0250,
      current_operator_lng: 76.9620,
      estimated_travel_distance_km: 8.5,
      estimated_arrival_minutes: 20,
      farmer_name: 'farmer',
      farmer_phone: '+919876543211',
      owner_name: 'owner',
      owner_phone: '+919876543212',
      machine_title: 'John Deere 5050D Tractor',
      machine_category: 'Tractor',
      machine_image: 'https://images.unsplash.com/photo-1592878904946-b3cd8ae243d0?auto=format&fit=crop&q=80&w=600',
      start_date: '2026-06-20T09:00:00.000Z',
      end_date: '2026-06-23T18:00:00.000Z',
      requested_at: new Date().toISOString(),
      accepted_at: null,
      status_notes: 'AI Matched with score 94.2/100',
      status_history: [
        { id: 1, from_status: '', to_status: 'REQUESTED', recorded_at: new Date().toISOString(), note: 'Matched by AI Engine' }
      ]
    }
  ];

  const puneOperatorProfiles = [
    {
      id: 21,
      user_id: 21,
      username: 'operator_rajesh',
      full_name: 'Rajesh Pawar',
      phone: '+919822022001',
      experience_years: 8,
      skills: ['Tractor Operation', 'Deep Ploughing', 'Paddy Puddling', 'Laser Levelling'],
      supported_machinery: ['Tractor', 'Plough', 'Rotavator'],
      service_area: 'Hinjawadi, Maan & Marunji Rural, Pune',
      service_radius_km: 30.0,
      current_latitude: 18.5912,
      current_longitude: 73.7389,
      working_hours: '06:00 AM - 07:00 PM',
      is_available: true,
      is_online: true,
      current_work_status: 'Available',
      verification_status: 'Verified',
      verification_notes: 'All licenses and KYC verified by admin.',
      license_number: 'MH-12-OP-2018-001',
      document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
      hourly_compensation_rate: 300.00,
      total_jobs_completed: 48,
      reliability_score: 4.9,
      aadhaar_kyc_status: 'Verified'
    },
    {
      id: 22,
      user_id: 22,
      username: 'operator_sunil',
      full_name: 'Sunil Gaikwad',
      phone: '+919822022002',
      experience_years: 6,
      skills: ['Multi-Crop Combine Harvester', 'Crop Threshing', 'Straw Management'],
      supported_machinery: ['Harvester', 'Tractor', 'Rotavator'],
      service_area: 'Wakad, Thergaon & Punawale, Pune',
      service_radius_km: 35.0,
      current_latitude: 18.5987,
      current_longitude: 73.7656,
      working_hours: '06:30 AM - 07:30 PM',
      is_available: true,
      is_online: true,
      current_work_status: 'Available',
      verification_status: 'Verified',
      verification_notes: 'Combine harvester specialist verified.',
      license_number: 'MH-12-OP-2019-002',
      document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
      hourly_compensation_rate: 350.00,
      total_jobs_completed: 36,
      reliability_score: 4.8,
      aadhaar_kyc_status: 'Verified'
    },
    {
      id: 23,
      user_id: 23,
      username: 'operator_amit',
      full_name: 'Amit Bhosale',
      phone: '+919822022003',
      experience_years: 5,
      skills: ['Precision Seed Drilling', 'Rotavator Tillage', 'Bed Making'],
      supported_machinery: ['Rotavator', 'Seed Drill', 'Cultivator'],
      service_area: 'Baner, Balewadi & Sus, Pune',
      service_radius_km: 25.0,
      current_latitude: 18.5590,
      current_longitude: 73.7868,
      working_hours: '07:00 AM - 06:30 PM',
      is_available: true,
      is_online: true,
      current_work_status: 'Available',
      verification_status: 'Verified',
      verification_notes: 'Tillage and seeding certified.',
      license_number: 'MH-12-OP-2020-003',
      document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
      hourly_compensation_rate: 280.00,
      total_jobs_completed: 29,
      reliability_score: 4.7,
      aadhaar_kyc_status: 'Verified'
    },
    {
      id: 24,
      user_id: 24,
      username: 'operator_ganesh',
      full_name: 'Ganesh More',
      phone: '+919822022004',
      experience_years: 9,
      skills: ['Sugarcane Heavy Harvester', 'Subsoiler', 'Heavy Tractor Cultivation'],
      supported_machinery: ['Harvester', 'Tractor', 'Cultivator', 'Rotavator'],
      service_area: 'Hadapsar, Manjari & Phursungi, Pune',
      service_radius_km: 40.0,
      current_latitude: 18.5089,
      current_longitude: 73.9259,
      working_hours: '06:00 AM - 06:00 PM',
      is_available: false,
      is_online: true,
      current_work_status: 'Busy',
      verification_status: 'Verified',
      verification_notes: 'Heavy machinery operator license verified.',
      license_number: 'MH-12-OP-2017-004',
      document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
      hourly_compensation_rate: 320.00,
      total_jobs_completed: 62,
      reliability_score: 4.95,
      aadhaar_kyc_status: 'Verified'
    },
    {
      id: 25,
      user_id: 25,
      username: 'operator_sachin',
      full_name: 'Sachin Chavan',
      phone: '+919822022005',
      experience_years: 4,
      skills: ['Orchard Boom Sprayer', 'Knapsack Power Sprayer', 'Pest Control'],
      supported_machinery: ['Sprayer', 'Tractor', 'Cultivator'],
      service_area: 'Wagholi, Lonikand & Bakori, Pune',
      service_radius_km: 25.0,
      current_latitude: 18.5808,
      current_longitude: 73.9787,
      working_hours: '07:00 AM - 05:30 PM',
      is_available: false,
      is_online: false,
      current_work_status: 'Offline',
      verification_status: 'Verified',
      verification_notes: 'Spraying specialist verified.',
      license_number: 'MH-12-OP-2021-005',
      document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
      hourly_compensation_rate: 250.00,
      total_jobs_completed: 18,
      reliability_score: 4.6,
      aadhaar_kyc_status: 'Verified'
    }
  ];

  const defaultDB = {
    users: mockUsers,
    equipment: mockEquipment,
    bookings: mockBookings,
    operator_profiles: [defaultOperatorProfile, ...puneOperatorProfiles],
    operator_assignments: defaultAssignments,
    messages: [
      { id: 1, booking: 1, sender: 1, sender_name: "farmer", content: "Hi! Is the tractor service ready?", timestamp: "2026-06-18T10:05:00.000Z" },
    ],
    notifications: [
      { id: 1, user: 2, content: "New booking request from farmer for your John Deere 5050D Tractor.", is_read: false, created_at: "2026-06-18T10:00:05.000Z" }
    ],
    tickets: [
      { id: 1, user: 1, username: "farmer", subject: "Issue with Booking Payment", message: "My payment went through but booking is pending.", status: "Open", priority: "High", created_at: "2026-06-18T10:10:00.000Z" }
    ]
  };

  defaultDB.equipment = normalizeEquipmentApproval(defaultDB.equipment);
  try {
    localStorage.setItem('agrirent_mock_db', JSON.stringify(defaultDB));
  } catch (e) {
    console.warn("Storage writing restricted:", e);
  }
  return defaultDB;
};

const saveMockDB = (db) => {
  try {
    localStorage.setItem('agrirent_mock_db', JSON.stringify(db));
  } catch (e) {
    console.warn("Storage writing restricted:", e);
  }
};

const mockApiRouter = async (endpoint, options = {}) => {
  const db = getMockDB();
  db.equipment = Array.isArray(db.equipment) ? normalizeEquipmentApproval(db.equipment) : [];
  db.bookings = Array.isArray(db.bookings) ? db.bookings : [];
  db.notifications = Array.isArray(db.notifications) ? db.notifications : [];
  db.operator_profiles = Array.isArray(db.operator_profiles) ? db.operator_profiles : [];
  db.booking_quotes = Array.isArray(db.booking_quotes) ? db.booking_quotes : [];
  db.operator_assignments = Array.isArray(db.operator_assignments) ? db.operator_assignments : [];
  db.payment_transactions = Array.isArray(db.payment_transactions) ? db.payment_transactions : [];
  const token = localStorage.getItem('accessToken');
  let currentUser = null;
  if (token) {
    if (token.startsWith('mock-')) {
      const userId = parseInt(token.replace('mock-token-', ''));
      currentUser = db.users.find(u => u.id === userId);
    } else {
      // Decode real JWT payload to identify user id/role when falling back to mock router
      try {
        const base64Url = token.split('.')[1];
        if (base64Url) {
          const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
          const jsonPayload = decodeURIComponent(
            atob(base64)
              .split('')
              .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
              .join('')
          );
          const decoded = JSON.parse(jsonPayload);
          if (decoded && (decoded.user_id || decoded.id)) {
            const uid = decoded.user_id || decoded.id;
            currentUser = db.users.find(u => u.id === uid) || {
              id: uid,
              username: decoded.username || 'farmer',
              email: decoded.email || 'farmer@agrirent.com',
              role: decoded.role || 'Farmer',
              phone_number: '+919876543211',
              is_verified: true
            };
          }
        }
      } catch (e) {
        console.warn("Could not decode active JWT in mock router:", e);
      }
    }
  }

  // Fallback: If still no currentUser, check if a farmer user exists or default to first Farmer
  if (!currentUser) {
    currentUser = db.users.find(u => u.role === 'Farmer') || db.users[0] || {
      id: 1,
      username: 'farmer',
      email: 'farmer@agrirent.com',
      role: 'Farmer',
      phone_number: '+919876543211',
      is_verified: true
    };
  }

  const method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : {};
  console.log(`[Mock API Intercept] ${method} ${endpoint}`, body);

  const getQueryParams = (url) => {
    const params = {};
    const qIndex = url.indexOf('?');
    if (qIndex !== -1) {
      const qString = url.substring(qIndex + 1);
      qString.split('&').forEach(pair => {
        const [k, v] = pair.split('=');
        params[k] = decodeURIComponent(v || '');
      });
    }
    return params;
  };
  const queryParams = getQueryParams(endpoint);
  const cleanEndpoint = endpoint.split('?')[0];

  const activeBookingStatuses = new Set(['Pending', 'Approved', 'Awaiting Dispatch', 'In Transit', 'Arrived', 'In Progress']);
  const activeAssignmentStatuses = new Set([
    'REQUESTED', 'ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP',
    'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS'
  ]);
  const parseMockBoolean = (value, name, fallback = false) => {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'boolean') return value;
    if (value === 0 || value === 1) return Boolean(value);
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
      if (['false', '0', 'no', 'off', ''].includes(normalized)) return false;
    }
    throw new Error(`${name} must be a boolean.`);
  };
  const finiteNumber = (value, name, min, max) => {
    if (value === undefined || value === null || value === '') throw new Error(`${name} is required.`);
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be a finite number from ${min} to ${max}.`);
    return parsed;
  };
  const distanceKm = (lat1, lng1, lat2, lng2) => {
    const coordinates = [lat1, lng1, lat2, lng2].map(Number);
    if (!coordinates.every(Number.isFinite)) return 99999;
    const [latitude1, longitude1, latitude2, longitude2] = coordinates;
    const rad = Math.PI / 180;
    const dLat = (latitude2 - latitude1) * rad;
    const dLng = (longitude2 - longitude1) * rad;
    const a = Math.min(1, Math.max(0,
      Math.sin(dLat / 2) ** 2 + Math.cos(latitude1 * rad) * Math.cos(latitude2 * rad) * Math.sin(dLng / 2) ** 2
    ));
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };
  const hasEquipmentConflict = (equipmentId, startMs, endMs, pendingBookings = []) => {
    const overlaps = (booking) => {
      if (Number(booking.equipment) !== Number(equipmentId) || !activeBookingStatuses.has(booking.status)) return false;
      const existingStart = new Date(booking.start_date).getTime();
      const existingEnd = new Date(booking.end_date).getTime();
      return Number.isFinite(existingStart) && Number.isFinite(existingEnd) && existingStart < endMs && existingEnd > startMs;
    };
    return db.bookings.some(overlaps) || pendingBookings.some(overlaps);
  };

  const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
  const normalizeMockCoordinate = (value) => Math.round(Number(value) * 1e6) / 1e6;
  const equipmentLatitude = (equipment) => Number(equipment.location_latitude ?? equipment.latitude);
  const equipmentLongitude = (equipment) => Number(equipment.location_longitude ?? equipment.longitude);
  const seasonForDate = (date) => {
    const month = date.getUTCMonth() + 1;
    if ([6, 7, 8, 9].includes(month)) return 'Kharif Peak Sowing';
    if ([10, 11].includes(month)) return 'Kharif Harvest & Rabi Sowing';
    if ([12, 1].includes(month)) return 'Rabi Crop Care';
    if ([2, 3, 4].includes(month)) return 'Rabi Harvest & Summer Prep';
    return 'Summer Off-Season';
  };
  const seasonalFactorFor = (season, category) => {
    const normalized = String(category || '').trim().toLowerCase();
    if (season === 'Kharif Peak Sowing') {
      return ['tractor', 'rotavator', 'plough', 'cultivator', 'seed'].some(word => normalized.includes(word))
        ? [1.15, 'Peak Kharif sowing window: High regional soil preparation activity (+15%)']
        : [1.05, 'Active Kharif farming season (+5%)'];
    }
    if (season === 'Kharif Harvest & Rabi Sowing') {
      if (normalized.includes('harvester')) return [1.25, 'Peak autumn harvesting season: Maximum grain & crop harvesting (+25%)'];
      if (['tractor', 'rotavator', 'seeder', 'cultivator', 'plough'].some(word => normalized.includes(word))) {
        return [1.15, 'Rabi sowing preparation & post-harvest transport (+15%)'];
      }
      return [1.05, 'High-demand transition period (+5%)'];
    }
    if (season === 'Rabi Crop Care') {
      if (['sprayer', 'protection'].some(word => normalized.includes(word))) return [1.20, 'Peak crop protection & chemical spraying period (+20%)'];
      if (normalized.includes('tractor')) return [1.00, 'Standard regular season rate (1.0x)'];
      return [0.95, 'Moderate agricultural activity (-5%)'];
    }
    if (season === 'Rabi Harvest & Summer Prep') {
      return normalized.includes('harvester')
        ? [1.20, 'Rabi grain harvest window (+20%)']
        : [1.05, 'Summer harvest operations (+5%)'];
    }
    return [0.88, 'Summer off-season promotional discount (-12%)'];
  };
  const calculateMockDemand = (equipment, startMs, endMs) => {
    const equipmentId = Number(equipment.id);
    const eqLat = equipmentLatitude(equipment);
    const eqLng = equipmentLongitude(equipment);
    const peers = db.equipment.filter(item =>
      Number(item.id) !== equipmentId &&
      item.approval_status === 'Approved' &&
      item.category === equipment.category &&
      Math.round(distanceKm(eqLat, eqLng, equipmentLatitude(item), equipmentLongitude(item)) * 100) / 100 <= 35
    );
    const clusterIds = new Set([equipmentId, ...peers.map(item => Number(item.id))]);
    const overlappingJobs = db.bookings.filter(booking => {
      if (!clusterIds.has(Number(booking.equipment)) || !activeBookingStatuses.has(booking.status)) return false;
      const existingStart = new Date(booking.start_date).getTime();
      const existingEnd = new Date(booking.end_date).getTime();
      return Number.isFinite(existingStart) && Number.isFinite(existingEnd) && existingStart < endMs && existingEnd > startMs;
    }).length;
    const utilizationRatio = overlappingJobs / Math.max(1, clusterIds.size);
    if (utilizationRatio >= 0.70) return [1.20, 'High Demand', `High local cluster utilization (${overlappingJobs} active jobs for ${clusterIds.size} machines, +20%)`];
    if (utilizationRatio >= 0.35) return [1.10, 'Medium Demand', `Moderate regional demand (${overlappingJobs} active jobs in area, +10%)`];
    if (utilizationRatio <= 0.10) return [0.92, 'Low Demand', 'Plentiful machinery available in cluster (Prompt-booking discount, -8%)'];
    return [1.00, 'Normal Demand', 'Standard cluster equipment availability (1.0x)'];
  };

  const createMockQuote = (input) => {
    if (!['Farmer', 'Admin'].includes(currentUser?.role)) throw new Error('Only Farmers can request booking quotes.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Quote request body must be a JSON object.');
    const rawEquipmentId = input.equipment_id || input.equipment;
    const equipmentId = Number(rawEquipmentId);
    if (!Number.isInteger(equipmentId)) throw new Error('equipment_id must be an integer.');
    const equipment = db.equipment.find(item => Number(item.id) === equipmentId && item.approval_status === 'Approved');
    if (!equipment) throw new Error('Approved equipment listing not found.');

    if (!input.start_date || !input.end_date) throw new Error('Both start_date and end_date are required.');
    const start = new Date(input.start_date);
    const end = new Date(input.end_date);
    const startMs = start.getTime();
    const endMs = end.getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new Error('start_date and end_date must be valid ISO-8601 datetimes.');
    if (endMs <= startMs) throw new Error('end_date must be strictly after start_date.');
    if (startMs <= Date.now()) throw new Error('start_date must be in the future.');
    const hours = (endMs - startMs) / 3600000;
    if (hours <= 0 || hours > 24 * 90) throw new Error('Booking duration must be between one minute and 90 days.');

    const rentalType = String(input.rental_type || 'hourly').trim().toLowerCase();
    if (!['hourly', 'daily'].includes(rentalType)) throw new Error("rental_type must be either 'hourly' or 'daily'.");
    const billedUnits = rentalType === 'daily' ? Math.max(1, Math.ceil(hours / 24)) : Math.round(Math.max(1, hours) * 100) / 100;
    if (input.duration !== undefined && input.duration !== null && input.duration !== '') {
      const requestedDuration = Number(input.duration);
      const tolerance = rentalType === 'hourly' ? 0.02 : 0.01;
      if (!Number.isFinite(requestedDuration) || requestedDuration < 0.01 || requestedDuration > 24 * 90 || Math.abs(requestedDuration - billedUnits) > tolerance) {
        throw new Error('duration must match the selected start_date/end_date interval.');
      }
    }

    const acreage = Number(input.acreage === undefined ? 2 : input.acreage);
    if (!Number.isFinite(acreage) || acreage < 0.01 || acreage > 10000) throw new Error('acreage must be a valid number from 0.01 to 10000.');
    const requiresOperator = parseMockBoolean(input.requires_operator, 'requires_operator');
    const insuranceOptIn = parseMockBoolean(input.insurance_opt_in, 'insurance_opt_in');
    const microRentalShared = parseMockBoolean(input.micro_rental_shared, 'micro_rental_shared');
    const rawDelivery = String(input.delivery_option || 'Pickup').trim().toLowerCase();
    if (!['pickup', 'delivery'].includes(rawDelivery)) throw new Error("delivery_option must be 'Pickup' or 'Delivery'.");
    const deliveryOption = rawDelivery === 'delivery' ? 'Delivery' : 'Pickup';
    const latInput = input.farm_latitude !== undefined ? input.farm_latitude : input.farmer_lat;
    const lngInput = input.farm_longitude !== undefined ? input.farm_longitude : input.farmer_lng;
    const farmerLat = finiteNumber(latInput, 'farmer_lat', -90, 90);
    const farmerLng = finiteNumber(lngInput, 'farmer_lng', -180, 180);
    const farmAddress = String(input.farm_address || input.farmer_address || '').trim();
    if ((deliveryOption === 'Delivery' || requiresOperator) && !farmAddress) {
      throw new Error('farm_address is required for delivery or operator bookings.');
    }
    if (farmAddress.length > 255) throw new Error('farm_address must be 255 characters or fewer.');
    const farmingOperation = String(input.farming_operation || 'Land Preparation').trim();
    if (!farmingOperation || farmingOperation.length > 100) throw new Error('farming_operation must contain 1 to 100 characters.');

    const normalizedFarmerLat = normalizeMockCoordinate(farmerLat);
    const normalizedFarmerLng = normalizeMockCoordinate(farmerLng);
    const normalizedStart = start.toISOString();
    const normalizedEnd = end.toISOString();
    const equipmentLat = equipmentLatitude(equipment);
    const equipmentLng = equipmentLongitude(equipment);
    const distance = Math.round(distanceKm(normalizedFarmerLat, normalizedFarmerLng, equipmentLat, equipmentLng) * 100) / 100;
    const conflicts = hasEquipmentConflict(equipmentId, startMs, endMs);
    const hourlyRate = Number(equipment.rental_price_per_hour || 0);
    const unitRate = rentalType === 'daily' ? roundMoney(hourlyRate * 8) : hourlyRate;
    const rawBase = roundMoney(unitRate * billedUnits);
    const seasonName = seasonForDate(start);
    const [seasonalFactor, seasonalReason] = seasonalFactorFor(seasonName, equipment.category);
    const [demandFactor, demandLevel, demandReason] = calculateMockDemand(equipment, startMs, endMs);
    const combinedMultiplier = Math.max(0.80, Math.min(1.35, Math.round(seasonalFactor * demandFactor * 1000) / 1000));
    const adjustedRental = roundMoney(rawBase * combinedMultiplier);
    const demandAdjustment = roundMoney(adjustedRental - rawBase);
    const operatorRate = rentalType === 'daily' ? 1200 : 150;
    const operatorCharges = requiresOperator ? roundMoney(operatorRate * billedUnits) : 0;
    const operatorExplanation = !requiresOperator
      ? 'Self-drive rental (No operator requested)'
      : rentalType === 'daily'
        ? `Certified operator: ${billedUnits} day(s) @ ₹${operatorRate}/day`
        : `Certified operator: ${billedUnits} hr(s) @ ₹${operatorRate}/hr`;
    let discountPct = 0;
    let discountReason = 'Standard rate tier';
    if (rentalType === 'daily') {
      if (billedUnits >= 7) {
        discountPct = 0.10;
        discountReason = 'Weekly multi-day rental discount (-10%)';
      } else if (billedUnits >= 3) {
        discountPct = 0.05;
        discountReason = 'Multi-day rental discount (-5%)';
      }
    } else if (billedUnits >= 16) {
      discountPct = 0.08;
      discountReason = 'Extended shift discount (16+ hours, -8%)';
    } else if (billedUnits >= 8) {
      discountPct = 0.05;
      discountReason = 'Full-day shift hourly discount (8+ hours, -5%)';
    }
    const durationDiscount = roundMoney(adjustedRental * discountPct);
    const sharedDiscount = microRentalShared ? roundMoney(adjustedRental * 0.40) : 0;
    const totalDiscounts = roundMoney(durationDiscount + sharedDiscount);
    const insuranceUnits = rentalType === 'daily' ? billedUnits : Math.max(1, Math.ceil(billedUnits / 24));
    const insuranceCharges = insuranceOptIn ? roundMoney(150 * insuranceUnits) : 0;
    const transportCharges = deliveryOption === 'Delivery' ? roundMoney(Math.max(200, distance * 20)) : 0;
    const transportExplanation = deliveryOption === 'Delivery'
      ? `Farm gate delivery: ${distance} km @ ₹20.0/km (Min ₹200)`
      : 'Self-pickup from owner location (₹0.00)';
    const taxable = Math.max(0, adjustedRental + operatorCharges + transportCharges + insuranceCharges - totalDiscounts);
    const taxes = roundMoney(taxable * 0.05);
    const estimatedTotal = roundMoney(taxable + taxes);
    const now = Date.now();
    const quoteId = `qte_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const expiresAt = new Date(now + 15 * 60000).toISOString();
    const payload = {
      equipment_id: equipmentId,
      start_date: normalizedStart,
      end_date: normalizedEnd,
      rental_type: rentalType,
      duration: billedUnits,
      acreage,
      farming_operation: farmingOperation,
      requires_operator: requiresOperator,
      delivery_option: deliveryOption,
      insurance_opt_in: insuranceOptIn,
      micro_rental_shared: microRentalShared,
      farmer_lat: normalizedFarmerLat,
      farmer_lng: normalizedFarmerLng,
      farm_address: farmAddress,
    };
    const pricingBreakdown = {
      unit_base_rate: unitRate,
      rate_unit: rentalType === 'daily' ? 'day' : 'hour',
      billed_units: billedUnits,
      raw_base_rental: rawBase,
      season_name: seasonName,
      seasonal_factor: seasonalFactor,
      seasonal_reason: seasonalReason,
      demand_level: demandLevel,
      demand_factor: demandFactor,
      demand_reason: demandReason,
      combined_multiplier: combinedMultiplier,
      adjusted_rental: adjustedRental,
      demand_adjustment: demandAdjustment,
      requires_operator: requiresOperator,
      operator_charges: operatorCharges,
      operator_explanation: operatorExplanation,
      delivery_option: deliveryOption,
      transport_charges: transportCharges,
      transport_explanation: transportExplanation,
      insurance_opt_in: insuranceOptIn,
      insurance_charges: insuranceCharges,
      duration_discount_pct: Math.round(discountPct * 100),
      duration_discount_amount: durationDiscount,
      duration_discount_reason: discountReason,
      micro_rental_shared: microRentalShared,
      shared_coop_discount: sharedDiscount,
      total_discounts: totalDiscounts,
      gst_tax_rate_pct: 5,
      taxes_amount: taxes,
      estimated_total: estimatedTotal,
    };
    const quote = {
      quote_id: quoteId,
      quote_expires_at: expiresAt,
      is_expired: false,
      equipment_id: equipment.id,
      equipment_title: equipment.title,
      equipment_category: equipment.category,
      equipment_image: equipment.image_url,
      owner_id: equipment.owner,
      owner_name: equipment.owner_name || 'Equipment Owner',
      owner_rating: equipment.owner_rating || 4.8,
      farmer_location: { latitude: normalizedFarmerLat, longitude: normalizedFarmerLng },
      equipment_location: { latitude: equipmentLat, longitude: equipmentLng, address: equipment.address || '' },
      distance_km: distance,
      acreage,
      farming_operation: farmingOperation,
      rental_type: rentalType,
      duration: billedUnits,
      start_date: normalizedStart,
      end_date: normalizedEnd,
      pricing_breakdown: pricingBreakdown,
      is_available: equipment.is_available !== false && !conflicts,
      has_conflict: conflicts,
      conflict_message: conflicts ? 'Selected time slot conflicts with another reservation for this machinery.' : null,
    };
    db.booking_quotes.push({
      quote_id: quoteId,
      farmer: currentUser.id,
      equipment: equipment.id,
      start_date: normalizedStart,
      end_date: normalizedEnd,
      payload,
      pricing_breakdown: pricingBreakdown,
      total_amount: estimatedTotal,
      expires_at: expiresAt,
      booking_id: null,
      consumed_at: null,
      created_at: new Date(now).toISOString(),
    });
    saveMockDB(db);
    return quote;
  };

  const buildValidatedCartItem = (quote, input) => {
    const breakdown = quote.pricing_breakdown;
    const quotePayload = db.booking_quotes.find(item => item.quote_id === quote.quote_id)?.payload || {};
    return {
      latitude: quote.farmer_location.latitude,
      longitude: quote.farmer_location.longitude,
      farmer_lat: quote.farmer_location.latitude,
      farmer_lng: quote.farmer_location.longitude,
      farm_address: quotePayload.farm_address || input.farm_address || input.farmer_address || '',
      quote_id: quote.quote_id,
      quote_expires_at: quote.quote_expires_at,
      equipment_id: quote.equipment_id,
      equipment_title: quote.equipment_title,
      equipment_category: quote.equipment_category,
      equipment_image: quote.equipment_image,
      owner_id: quote.owner_id,
      owner_name: quote.owner_name,
      distance_km: quote.distance_km,
      farming_operation: quote.farming_operation,
      acreage: quote.acreage,
      start_date: quote.start_date,
      end_date: quote.end_date,
      rental_type: quote.rental_type,
      duration: quote.duration,
      hourly_rate: quote.rental_type === 'hourly' ? breakdown.unit_base_rate : roundMoney(breakdown.unit_base_rate / 8),
      daily_rate: quote.rental_type === 'daily' ? breakdown.unit_base_rate : roundMoney(breakdown.unit_base_rate * 8),
      rental_base_amount: breakdown.raw_base_rental,
      season_name: breakdown.season_name,
      seasonal_factor: breakdown.seasonal_factor,
      seasonal_reason: breakdown.seasonal_reason,
      demand_level: breakdown.demand_level,
      demand_factor: breakdown.demand_factor,
      demand_reason: breakdown.demand_reason,
      adjusted_rental: breakdown.adjusted_rental,
      demand_adjustment: breakdown.demand_adjustment,
      requires_operator: quotePayload.requires_operator,
      selected_operator_profile: input.selected_operator_profile ?? input.operator_id ?? null,
      operator_charges: breakdown.operator_charges,
      operator_charge: breakdown.operator_charges,
      operator_explanation: breakdown.operator_explanation,
      delivery_option: breakdown.delivery_option,
      transport_charges: breakdown.transport_charges,
      delivery_charge: breakdown.transport_charges,
      transport_explanation: breakdown.transport_explanation,
      insurance_opt_in: quotePayload.insurance_opt_in,
      insurance_charges: breakdown.insurance_charges,
      insurance_charge: breakdown.insurance_charges,
      micro_rental_shared: quotePayload.micro_rental_shared,
      duration_discount_amount: breakdown.duration_discount_amount,
      duration_discount_reason: breakdown.duration_discount_reason,
      shared_coop_discount: breakdown.shared_coop_discount,
      total_discounts: breakdown.total_discounts,
      gst_tax: breakdown.taxes_amount,
      item_total: breakdown.estimated_total,
      estimated_cost: breakdown.estimated_total,
      is_available: quote.is_available,
      has_conflict: quote.has_conflict,
      conflict_warning: quote.conflict_message,
    };
  };

  const prepareMockBooking = (input, user, pendingBookings = []) => {
    if (user?.role !== 'Farmer') throw new Error('Only Farmers can create booking requests.');
    const quoteId = String(input.quote_id || '').trim();
    if (!quoteId) throw new Error('quote_id is required. Request and review a server quote before booking.');
    const quote = db.booking_quotes.find(item => item.quote_id === quoteId);
    if (!quote) throw new Error('Quote not found. Request a new quote.');
    if (Number(quote.farmer) !== Number(user.id)) throw new Error('This quote belongs to a different Farmer.');
    if (quote.booking_id || quote.consumed_at) throw new Error('This quote has already been used.');
    if (new Date(quote.expires_at).getTime() <= Date.now()) throw new Error('This quote has expired. Request a new quote.');
    const equipmentId = Number(input.equipment || input.equipment_id);
    if (equipmentId !== Number(quote.equipment)) throw new Error('equipment does not match the accepted quote.');
    const equipment = db.equipment.find(item => Number(item.id) === equipmentId && item.approval_status === 'Approved');
    if (!equipment) throw new Error('Equipment listing is not approved or no longer exists.');
    if (equipment.is_available === false) throw new Error('Equipment is marked unavailable for maintenance.');
    const expected = quote.payload;
    const compareDate = (value, expectedValue) => new Date(value).getTime() === new Date(expectedValue).getTime();
    for (const field of ['start_date', 'end_date']) {
      if (input[field] !== undefined && !compareDate(input[field], expected[field])) throw new Error(`${field} does not match the accepted quote. Request a fresh quote.`);
    }
    for (const field of ['requires_operator', 'insurance_opt_in', 'micro_rental_shared']) {
      if (input[field] !== undefined && parseMockBoolean(input[field], field) !== Boolean(expected[field])) throw new Error(`${field} does not match the accepted quote. Request a fresh quote.`);
    }
    const numericFields = {
      duration: 'duration', acreage: 'acreage', farmer_lat: 'farmer_lat', farmer_lng: 'farmer_lng',
      farm_latitude: 'farmer_lat', farm_longitude: 'farmer_lng'
    };
    for (const [field, expectedField] of Object.entries(numericFields)) {
      if (input[field] !== undefined && Number(input[field]) !== Number(expected[expectedField])) throw new Error(`${field} does not match the accepted quote. Request a fresh quote.`);
    }
    const stringFields = {
      rental_type: 'rental_type', farming_operation: 'farming_operation', delivery_option: 'delivery_option',
      farm_address: 'farm_address', farmer_address: 'farm_address'
    };
    for (const [field, expectedField] of Object.entries(stringFields)) {
      if (input[field] !== undefined && String(input[field] || '').trim() !== String(expected[expectedField] || '').trim()) throw new Error(`${field} does not match the accepted quote. Request a fresh quote.`);
    }
    if (hasEquipmentConflict(equipmentId, new Date(quote.start_date).getTime(), new Date(quote.end_date).getTime(), pendingBookings)) {
      throw new Error('Conflicting equipment reservation detected for the selected dates.');
    }

    const requiresOperator = Boolean(expected.requires_operator);
    const rawOperatorId = input.selected_operator_profile ?? input.operator_id;
    let selectedOperator = null;
    if (!requiresOperator && rawOperatorId !== undefined && rawOperatorId !== null && rawOperatorId !== '') {
      throw new Error('selected_operator_profile is only valid when requires_operator is true.');
    }
    if (requiresOperator && rawOperatorId !== undefined && rawOperatorId !== null && rawOperatorId !== '') {
      selectedOperator = (db.operator_profiles || []).find(profile => Number(profile.id) === Number(rawOperatorId));
      if (!selectedOperator || selectedOperator.verification_status !== 'Verified' || !selectedOperator.is_online || !selectedOperator.is_available) {
        throw new Error('Selected operator is not currently verified and available.');
      }
      if (!(selectedOperator.supported_machinery || []).includes(equipment.category)) throw new Error('Selected operator is not certified for this equipment category.');
      const operatorLat = Number(selectedOperator.current_latitude);
      const operatorLng = Number(selectedOperator.current_longitude);
      const radius = Number(selectedOperator.service_radius_km || 0);
      if (distanceKm(operatorLat, operatorLng, equipmentLatFromDb(equipment), equipmentLngFromDb(equipment)) > radius ||
          distanceKm(equipmentLatFromDb(equipment), equipmentLngFromDb(equipment), expected.farmer_lat, expected.farmer_lng) > radius) {
        throw new Error('Selected operator or equipment-to-farm route exceeds the operator service radius.');
      }
      const overlapsAssignment = (assignment) => {
        if (Number(assignment.operator) !== Number(selectedOperator.id) || !activeAssignmentStatuses.has(assignment.status)) return false;
        const existing = db.bookings.find(item => Number(item.id) === Number(assignment.booking));
        if (!existing) return false;
        return new Date(existing.start_date).getTime() < new Date(quote.end_date).getTime() && new Date(existing.end_date).getTime() > new Date(quote.start_date).getTime();
      };
      if (db.operator_assignments.some(overlapsAssignment)) throw new Error('Selected operator is already reserved for an overlapping job.');
    }

    const id = Math.max(0, ...db.bookings.map(item => Number(item.id) || 0)) + 1 + pendingBookings.length;
    const booking = {
      id,
      equipment: equipment.id,
      equipment_details: {
        id: equipment.id,
        title: equipment.title,
        category: equipment.category,
        rental_price_per_hour: equipment.rental_price_per_hour,
        location_latitude: equipmentLatFromDb(equipment),
        location_longitude: equipmentLngFromDb(equipment),
        address: equipment.address,
        owner: equipment.owner,
        owner_name: equipment.owner_name,
        image_url: equipment.image_url,
      },
      farmer: user.id,
      farmer_name: user.username,
      start_date: quote.start_date,
      end_date: quote.end_date,
      farm_latitude: expected.farmer_lat,
      farm_longitude: expected.farmer_lng,
      farm_address: expected.farm_address,
      status: 'Pending',
      total_cost: quote.total_amount,
      delivery_option: expected.delivery_option,
      notes: input.notes || '',
      created_at: new Date().toISOString(),
      quote_id: quote.quote_id,
      quote_expires_at: quote.expires_at,
      payment_status: 'Pending',
      escrow_status: 'N/A',
      micro_rental_shared: expected.micro_rental_shared,
      insurance_opt_in: expected.insurance_opt_in,
      insurance_claim_status: expected.insurance_opt_in ? 'Pending Policy Confirmation' : 'N/A',
      requires_operator: expected.requires_operator,
      selected_operator_profile: selectedOperator?.id || null,
      operator_assigned: null,
      carbon_saved_kg: Math.round(((new Date(quote.end_date) - new Date(quote.start_date)) / 3600000) * (expected.micro_rental_shared ? 12.4 : 8.5) * 100) / 100,
    };
    return { booking, quote, equipment };
  };

  const equipmentLatFromDb = (equipment) => Number(equipment.location_latitude ?? equipment.latitude ?? 0);
  const equipmentLngFromDb = (equipment) => Number(equipment.location_longitude ?? equipment.longitude ?? 0);
  const commitMockBooking = ({ booking, quote, equipment }) => {
    quote.booking_id = booking.id;
    quote.consumed_at = new Date().toISOString();
    db.bookings.push(booking);
    db.notifications.push({
      id: (db.notifications || []).length + 1,
      user: equipment.owner,
      content: `New booking request #${booking.id} from ${booking.farmer_name} for ${equipment.title} (₹${booking.total_cost}).`,
      is_read: false,
      created_at: new Date().toISOString(),
    });
  };

  // 1. Login
  if (cleanEndpoint === '/api/auth/login/' && method === 'POST') {
    const { email, username, password } = body;
    const identifier = (email || username || '').toLowerCase().trim();
    const user = db.users.find(u => 
      (u.email && u.email.toLowerCase() === identifier) || 
      (u.username && u.username.toLowerCase() === identifier)
    );
    if (user && user.password === password) {
      const mockToken = `mock-token-${user.id}`;
      return {
        token: { access: mockToken, refresh: `mock-refresh-${user.id}` },
        user: { id: user.id, username: user.username, email: user.email, role: user.role, phone_number: user.phone_number, is_verified: user.is_verified, is_email_verified: true }
      };
    }
    throw new Error("Invalid email or password.");
  }

  // 2. Register
  if (cleanEndpoint === '/api/auth/register/' && method === 'POST') {
    const { username, email, password, role, phone_number } = body;
    if (!email) throw new Error("Email is required.");
    if (password && password.length < 12) throw new Error("Password must be at least 12 characters long.");
    if (db.users.find(u => u.email && u.email.toLowerCase() === email.toLowerCase())) {
      throw new Error("An account with this email address already exists.");
    }
    if (db.users.find(u => u.username.toLowerCase() === username.toLowerCase())) {
      throw new Error("Username already exists.");
    }
    const newUser = {
      id: db.users.length + 1,
      username,
      email: email.toLowerCase(),
      role: role || 'Farmer',
      phone_number: phone_number || '',
      is_verified: false,
      is_email_verified: false,
      verification_token: 'demo-token-12345',
      password: password
    };
    db.users.push(newUser);
    saveMockDB(db);
    return {
      message: "User registered successfully. A 6-digit verification code has been dispatched to your email address.",
      username: newUser.username,
      email: newUser.email,
      is_email_verified: false
    };
  }

  // 2.5 Resend Verification Code
  if (cleanEndpoint === '/api/auth/resend-code/' && method === 'POST') {
    return {
      message: "A fresh 6-digit verification code has been sent to your email address.",
      email: body.email || body.username
    };
  }

  // 3. Verify Email / OTP
  if ((cleanEndpoint === '/api/auth/verify-email/' || cleanEndpoint === '/api/auth/verify-otp/') && method === 'POST') {
    const { email, username, token, otp_code } = body;
    const identifier = (email || username || '').toLowerCase().trim();
    const tokenVal = (token || otp_code || '').trim();

    if (tokenVal === '123456') {
      throw new Error("Invalid or expired verification token.");
    }

    const user = db.users.find(u => 
      (u.email && u.email.toLowerCase() === identifier) || 
      (u.username && u.username.toLowerCase() === identifier)
    );
    if (user) {
      user.is_verified = true;
      user.is_email_verified = true;
      saveMockDB(db);
      const mockToken = `mock-token-${user.id}`;
      return {
        message: "Email verified successfully. Welcome to AgriRent!",
        token: { access: mockToken, refresh: `mock-refresh-${user.id}` },
        user: { id: user.id, username: user.username, email: user.email, role: user.role, phone_number: user.phone_number, is_verified: user.is_verified, is_email_verified: true }
      };
    }
    throw new Error("Invalid or expired verification token.");
  }

  // 4. Forgot password
  if (cleanEndpoint === '/api/auth/forgot-password/' && method === 'POST') {
    return { message: "If an account with that email exists, password reset instructions have been sent." };
  }

  // 5. Reset password
  if (cleanEndpoint === '/api/auth/reset-password/' && method === 'POST') {
    const { email, username, token, otp_code, new_password } = body;
    const identifier = (email || username || '').toLowerCase().trim();
    const tokenVal = (token || otp_code || '').trim();

    if (tokenVal === '123456') {
      throw new Error("Invalid or expired reset token.");
    }
    if (new_password && new_password.length < 12) {
      throw new Error("Password must be at least 12 characters long.");
    }

    const user = db.users.find(u => 
      (u.email && u.email.toLowerCase() === identifier) || 
      (u.username && u.username.toLowerCase() === identifier)
    );
    if (user) {
      user.password = new_password;
      saveMockDB(db);
      return { message: "Password reset successfully. You can now login with your new password." };
    }
    throw new Error("Invalid or expired reset token.");
  }

  // 6. Token refresh
  if (cleanEndpoint === '/api/auth/refresh/' && method === 'POST') {
    const { refresh } = body;
    if (refresh && refresh.startsWith('mock-refresh-')) {
      const id = refresh.replace('mock-refresh-', '');
      return { access: `mock-token-${id}`, refresh: `mock-refresh-${id}` };
    }
    throw new Error("Invalid refresh token.");
  }

  // 7. Logout
  if (cleanEndpoint === '/api/auth/logout/' && method === 'POST') {
    return { message: "Successfully logged out." };
  }

  // 6. Profile fetch
  if (cleanEndpoint === '/api/auth/me/' && method === 'GET') {
    if (currentUser) {
      return { id: currentUser.id, username: currentUser.username, email: currentUser.email, role: currentUser.role, phone_number: currentUser.phone_number, is_verified: currentUser.is_verified };
    }
    throw new Error("Authentication credentials were not provided.");
  }

  // 7. Equipment list & creation
  if (cleanEndpoint === '/api/equipment/' && method === 'GET') {
    let list = [...db.equipment];
    if (currentUser.role === 'Admin') {
      // Admins can review every approval state.
    } else if (currentUser.role === 'Owner') {
      list = list.filter(e => String(e.owner) === String(currentUser.id));
    } else {
      list = list.filter(e => e.approval_status === 'Approved');
    }
    if (queryParams.category) {
      list = list.filter(e => e.category === queryParams.category);
    }
    if (queryParams.search) {
      list = list.filter(e => e.title.toLowerCase().includes(queryParams.search.toLowerCase()));
    }
    return list;
  }

  if (cleanEndpoint === '/api/equipment/' && method === 'POST') {
    if (!currentUser || (currentUser.role !== 'Owner' && currentUser.role !== 'Admin')) {
      throw new Error("Only equipment owners or admins can list equipment.");
    }
    const nextId = Math.max(0, ...db.equipment.map(e => Number(e.id) || 0)) + 1;
    const newEquip = {
      id: nextId,
      title: body.title,
      category: body.category,
      description: body.description,
      rental_price_per_hour: parseFloat(body.rental_price_per_hour || 600),
      location_latitude: 11.0168 + (Math.random() - 0.5) * 0.05,
      location_longitude: 76.9558 + (Math.random() - 0.5) * 0.05,
      address: body.address || "Coimbatore, Tamil Nadu",
      owner: currentUser.id,
      owner_name: currentUser.username,
      owner_phone: currentUser.phone_number || "+919876543212",
      image_url: body.image_url || EQUIPMENT_IMAGE_BY_CATEGORY[body.category] || EQUIPMENT_IMAGE_BY_CATEGORY.Tractor,
      is_available: true,
      is_verified: false,
      approval_status: 'Pending',
      rejection_reason: '',
      reviews: [],
      created_at: new Date().toISOString()
    };
    db.equipment.push(newEquip);
    saveMockDB(db);
    return newEquip;
  }

  if (cleanEndpoint.startsWith('/api/equipment/') && cleanEndpoint.endsWith('/verify/') && method === 'POST') {
    if (currentUser.role !== 'Admin') throw new Error('Only Admins can approve or reject equipment listings.');
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const item = db.equipment.find(e => e.id === id);
    if (!item) throw new Error('Equipment not found.');
    const action = String(body.action || body.status || 'approve').trim().toLowerCase();
    const nextStatus = ['approve', 'approved'].includes(action) ? 'Approved' :
      ['reject', 'rejected'].includes(action) ? 'Rejected' : null;
    if (!nextStatus) throw new Error("Action must be 'approve' or 'reject'.");
    const reason = nextStatus === 'Rejected'
      ? String(body.rejection_reason || body.reason || '').trim()
      : '';
    if (nextStatus === 'Rejected' && !reason) throw new Error('A rejection reason is required.');
    if (item.approval_status !== 'Pending') {
      if (item.approval_status === nextStatus) {
        return { approval_status: item.approval_status, is_verified: item.is_verified, rejection_reason: item.rejection_reason };
      }
      throw new Error(`Only pending listings can be reviewed; this listing is ${item.approval_status.toLowerCase()}.`);
    }
    item.approval_status = nextStatus;
    item.is_verified = nextStatus === 'Approved';
    item.rejection_reason = reason;
    db.notifications = db.notifications || [];
    db.notifications.push({
      id: Math.max(0, ...db.notifications.map(n => Number(n.id) || 0)) + 1,
      user: item.owner,
      content: nextStatus === 'Approved'
        ? `Your equipment listing "${item.title}" has been approved and is now visible to farmers.`
        : `Your equipment listing "${item.title}" was rejected. Reason: ${reason}`,
      is_read: false,
      created_at: new Date().toISOString()
    });
    saveMockDB(db);
    return { approval_status: item.approval_status, is_verified: item.is_verified, rejection_reason: item.rejection_reason };
  }

  // 8. Equipment Detail / Update / Delete
  if (cleanEndpoint.startsWith('/api/equipment/') && !cleanEndpoint.endsWith('/verify/') && !cleanEndpoint.endsWith('/reviews/') && method === 'GET') {
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const item = db.equipment.find(e => e.id === id);
    const canRead = item && (
      currentUser.role === 'Admin' ||
      (currentUser.role === 'Owner' && String(item.owner) === String(currentUser.id)) ||
      item.approval_status === 'Approved'
    );
    if (canRead) return item;
    throw new Error("Equipment not found.");
  }

  if (cleanEndpoint.startsWith('/api/equipment/') && !cleanEndpoint.endsWith('/verify/') && !cleanEndpoint.endsWith('/reviews/') && method === 'PUT') {
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const itemIndex = db.equipment.findIndex(e => e.id === id);
    if (itemIndex !== -1) {
      const item = db.equipment[itemIndex];
      if (currentUser.role !== 'Admin' && !(currentUser.role === 'Owner' && String(item.owner) === String(currentUser.id))) {
        throw new Error('Unauthorized change.');
      }
      const editableFields = { ...body };
      ['approval_status', 'rejection_reason', 'is_verified', 'owner'].forEach(field => delete editableFields[field]);
      const reviewableFields = [
        'title', 'category', 'description', 'rental_price_per_hour',
        'location_latitude', 'location_longitude', 'address', 'image_url'
      ];
      const materialEdit = reviewableFields.some(field =>
        Object.prototype.hasOwnProperty.call(editableFields, field) && item[field] !== editableFields[field]
      );
      const resubmittedForReview = currentUser.role === 'Owner' &&
        ['Approved', 'Rejected'].includes(item.approval_status) && materialEdit;
      db.equipment[itemIndex] = {
        ...item,
        ...editableFields,
        ...(resubmittedForReview ? { approval_status: 'Pending', is_verified: false, rejection_reason: '' } : {})
      };
      saveMockDB(db);
      return db.equipment[itemIndex];
    }
    throw new Error("Equipment not found.");
  }

  if (cleanEndpoint.startsWith('/api/equipment/') && !cleanEndpoint.endsWith('/verify/') && !cleanEndpoint.endsWith('/reviews/') && method === 'DELETE') {
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const item = db.equipment.find(e => e.id === id);
    if (!item) throw new Error('Equipment not found.');
    if (currentUser.role !== 'Admin' && !(currentUser.role === 'Owner' && String(item.owner) === String(currentUser.id))) {
      throw new Error('Unauthorized action.');
    }
    db.equipment = db.equipment.filter(e => e.id !== id);
    saveMockDB(db);
    return null;
  }

  // 9. Equipment reviews
  if (cleanEndpoint.startsWith('/api/equipment/') && cleanEndpoint.endsWith('/reviews/') && method === 'POST') {
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const item = db.equipment.find(e => e.id === id);
    if (item && item.approval_status === 'Approved') {
      const newReview = {
        id: (item.reviews?.length || 0) + 1,
        author_name: currentUser?.username || 'farmer',
        rating: parseInt(body.rating || 5),
        comment: body.comment || '',
        created_at: new Date().toISOString()
      };
      if (!item.reviews) item.reviews = [];
      item.reviews.push(newReview);
      saveMockDB(db);
      return newReview;
    }
    throw new Error("Equipment not found.");
  }

  // 10. Bookings list & creation
  if (cleanEndpoint === '/api/bookings/' && method === 'GET') {
    if (!currentUser) throw new Error("Unauthorized.");
    let list = [...db.bookings];
    if (currentUser.role === 'Owner') {
      list = list.filter(b => b.equipment_details?.owner === currentUser.id);
    } else if (currentUser.role === 'Farmer') {
      list = list.filter(b => b.farmer === currentUser.id);
    }
    return list;
  }

  if (cleanEndpoint === '/api/bookings/' && method === 'POST') {
    if (!currentUser) throw new Error('Unauthorized.');
    const prepared = prepareMockBooking(body, currentUser);
    commitMockBooking(prepared);
    saveMockDB(db);
    return prepared.booking;
  }

  if (cleanEndpoint === '/api/bookings/batch/' && method === 'POST') {
    if (currentUser?.role !== 'Farmer') throw new Error('Only Farmers can create booking requests.');
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 10) {
      throw new Error('items must be a non-empty list with at most 10 booking requests.');
    }
    const quoteIds = body.items.map(item => String(item?.quote_id || '').trim());
    if (quoteIds.some(id => !id) || new Set(quoteIds).size !== quoteIds.length) {
      throw new Error('Each item must contain a unique valid quote_id.');
    }
    const prepared = [];
    for (const item of body.items) {
      prepared.push(prepareMockBooking(item, currentUser, prepared.map(entry => entry.booking)));
    }
    prepared.forEach(commitMockBooking);
    saveMockDB(db);
    return prepared.map(entry => entry.booking);
  }

  // 11. Booking status patch
  if (cleanEndpoint.startsWith('/api/bookings/') && cleanEndpoint.endsWith('/status/') && method === 'PATCH') {
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const booking = db.bookings.find(b => b.id === id);
    if (!booking) throw new Error("Booking not found.");

    const newStatus = body.status;
    booking.status = newStatus;
    
    // This mock has no escrow, payout, or provider-refund integration.
    booking.escrow_status = 'N/A';

    const equipIndex = db.equipment.findIndex(e => e.id === booking.equipment);
    if (equipIndex !== -1) {
      if (newStatus === 'Completed' || newStatus === 'Rejected') {
        db.equipment[equipIndex].is_available = true;
      } else if (newStatus === 'Approved') {
        db.equipment[equipIndex].is_available = false;
      }
    }

    const notifiedUserId = (currentUser && currentUser.id === booking.farmer) ? booking.equipment_details.owner : booking.farmer;
    db.notifications.push({
      id: db.notifications.length + 1,
      user: notifiedUserId,
      content: `Booking #${booking.id} status updated to: ${newStatus}.`,
      is_read: false,
      created_at: new Date().toISOString()
    });

    saveMockDB(db);
    return booking;
  }

  // 12. Booking chat messages
  if (cleanEndpoint.startsWith('/api/bookings/') && cleanEndpoint.endsWith('/messages/')) {
    const bookingId = parseInt(cleanEndpoint.split('/')[3]);
    
    if (method === 'GET') {
      return db.messages.filter(m => m.booking === bookingId).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    }

    if (method === 'POST') {
      if (!currentUser) throw new Error("Unauthorized.");
      const booking = db.bookings.find(b => b.id === bookingId);
      if (!booking) throw new Error("Booking not found.");

      const newMsg = {
        id: db.messages.length + 1,
        booking: bookingId,
        sender: currentUser.id,
        sender_name: currentUser.username,
        content: body.content,
        timestamp: new Date().toISOString()
      };
      db.messages.push(newMsg);

      // Trigger automatic chatbot reply simulator
      setTimeout(() => {
        const currentDb = getMockDB();
        let replyContent = "";
        
        let respondentId = booking.equipment_details.owner;
        let respondentName = booking.equipment_details.owner_name || 'owner';

        if (currentUser.role === 'Farmer') {
          const ownerResponses = [
            "Hi! Thanks for the message. The machinery is inspected and ready for your farm.",
            "Yes, the equipment is fully serviced and the operator details are confirmed.",
            "We have confirmed your field requirements and are preparing logistics.",
            "Sure, let's connect over call to coordinate pickup/transit timing."
          ];
          replyContent = ownerResponses[Math.floor(Math.random() * ownerResponses.length)];
          respondentId = booking.equipment_details.owner;
          respondentName = booking.equipment_details.owner_name || 'owner';
        } else if (currentUser.role === 'Owner') {
          const farmerResponses = [
            "Great, thanks! I am preparing the field bounds for the machinery.",
            "Perfect. Please let me know once the machine is dispatched.",
            "Thank you for approving the request, looking forward to the field work.",
            "Understood, farm access gate is open for delivery."
          ];
          replyContent = farmerResponses[Math.floor(Math.random() * farmerResponses.length)];
          respondentId = booking.farmer;
          respondentName = booking.farmer_name || 'farmer';
        } else {
          // Operator or Admin
          const counterpartResponses = [
            "Coordinates received. Will meet you at the field entrance.",
            "Noted on field timing. Proceeding as scheduled.",
            "Understood, thanks for the update!"
          ];
          replyContent = counterpartResponses[Math.floor(Math.random() * counterpartResponses.length)];
          respondentId = booking.farmer;
          respondentName = booking.farmer_name || 'farmer';
        }

        const autoMsg = {
          id: currentDb.messages.length + 1,
          booking: bookingId,
          sender: respondentId,
          sender_name: respondentName,
          content: replyContent,
          timestamp: new Date().toISOString()
        };
        currentDb.messages.push(autoMsg);

        // Notify counterparties (Owner, Farmer, Operator)
        const recipientIds = new Set();
        if (booking.farmer && booking.farmer !== respondentId) recipientIds.add(booking.farmer);
        if (booking.equipment_details?.owner && booking.equipment_details.owner !== respondentId) recipientIds.add(booking.equipment_details.owner);
        if (booking.operator_assigned && booking.operator_assigned !== respondentId) recipientIds.add(booking.operator_assigned);

        recipientIds.forEach(uid => {
          currentDb.notifications.push({
            id: currentDb.notifications.length + 1,
            user: uid,
            content: `New message from ${respondentName} regarding booking #${bookingId} (${booking.equipment_details?.title || 'Machinery'}).`,
            is_read: false,
            created_at: new Date().toISOString()
          });
        });

        saveMockDB(currentDb);
        window.dispatchEvent(new CustomEvent('agrirent_new_message', { detail: { bookingId } }));
      }, 1500);

      saveMockDB(db);
      return newMsg;
    }
  }

  // 13. Notifications
  if (cleanEndpoint === '/api/notifications/' && method === 'GET') {
    if (!currentUser) throw new Error("Unauthorized.");
    return db.notifications.filter(n => n.user === currentUser.id).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  if (cleanEndpoint === '/api/notifications/' && method === 'PATCH') {
    if (!currentUser) throw new Error("Unauthorized.");
    db.notifications.forEach(n => {
      if (n.user === currentUser.id) n.is_read = true;
    });
    saveMockDB(db);
    return { message: "All notifications marked as read." };
  }

  // 14. Support Tickets
  if (cleanEndpoint === '/api/support/tickets/') {
    if (!currentUser) throw new Error("Unauthorized.");
    if (method === 'GET') {
      if (currentUser.role === 'Admin') {
        return db.tickets.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      }
      return db.tickets.filter(t => t.user === currentUser.id).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    }
    if (method === 'POST') {
      const newTicket = {
        id: db.tickets.length + 1,
        user: currentUser.id,
        username: currentUser.username,
        subject: body.subject,
        message: body.message,
        status: 'Open',
        priority: body.priority || 'Medium',
        created_at: new Date().toISOString()
      };
      db.tickets.push(newTicket);
      saveMockDB(db);
      return newTicket;
    }
  }

  if (cleanEndpoint.startsWith('/api/support/tickets/') && method === 'PATCH') {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const ticket = db.tickets.find(t => t.id === id);
    if (!ticket) throw new Error("Ticket not found.");
    ticket.status = body.status;
    saveMockDB(db);
    return ticket;
  }

  // 15. Dashboards Analytics
  if (cleanEndpoint === '/api/dashboard/farmer/' && method === 'GET') {
    const bookings = db.bookings.filter(b => b.farmer === currentUser?.id);
    const payments = db.payment_transactions.filter(p => p.farmer === currentUser?.id &&
      ['Captured', 'Refund Pending', 'Refunded'].includes(p.status) && p.error_code !== 'DUPLICATE_CAPTURE');
    const grossCaptured = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    const completedRefunds = payments.filter(payment => payment.status === 'Refunded')
      .reduce((sum, payment) => sum + (Number(payment.refund_amount) || 0), 0);
    const refund_pending_amount = payments.filter(payment => payment.status === 'Refund Pending')
      .reduce((sum, payment) => sum + (Number(payment.refund_amount) || Number(payment.amount) || 0), 0);
    const total_spent = Math.max(0, Math.round((grossCaptured - completedRefunds) * 100) / 100);
    return {
      total_bookings: bookings.length,
      active_rentals: bookings.filter(b => b.status === 'In Progress').length,
      pending_bookings: bookings.filter(b => b.status === 'Pending').length,
      completed_rentals: bookings.filter(b => b.status === 'Completed' || b.status === 'Closed').length,
      total_spent,
      refund_pending_amount
    };
  }

  if (cleanEndpoint === '/api/dashboard/owner/' && method === 'GET') {
    const listings = db.equipment.filter(e => e.owner === currentUser?.id);
    const bookings = db.bookings.filter(b => b.equipment_details?.owner === currentUser?.id);
    const payments = db.payment_transactions.filter(payment => bookings.some(booking => booking.id === payment.booking) &&
      ['Captured', 'Refund Pending', 'Refunded'].includes(payment.status) && payment.error_code !== 'DUPLICATE_CAPTURE');
    const grossCaptured = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    const completedRefunds = payments.filter(payment => payment.status === 'Refunded')
      .reduce((sum, payment) => sum + (Number(payment.refund_amount) || 0), 0);
    const refund_pending_amount = payments.filter(payment => payment.status === 'Refund Pending')
      .reduce((sum, payment) => sum + (Number(payment.refund_amount) || Number(payment.amount) || 0), 0);
    return {
      total_listings: listings.length,
      active_rentals: bookings.filter(b => b.status === 'In Progress').length,
      pending_bookings: bookings.filter(b => b.status === 'Pending').length,
      completed_rentals: bookings.filter(b => b.status === 'Completed' || b.status === 'Closed').length,
      total_earnings: 0,
      settled_earnings: 0,
      captured_payment_volume: Math.max(0, Math.round((grossCaptured - completedRefunds) * 100) / 100),
      refund_pending_amount,
      payout_integration_available: false
    };
  }

  if (cleanEndpoint === '/api/dashboard/admin/' && method === 'GET') {
    const total_listings = db.equipment.length;
    const utilized_bookings = new Set(db.bookings.filter(b => ['In Progress', 'Completed', 'Closed'].includes(b.status)).map(b => b.equipment)).size;
    const utilization_rate = total_listings > 0 ? Math.round((utilized_bookings / total_listings * 100) * 10) / 10 : 0.0;
    const validPayments = db.payment_transactions.filter(payment =>
      ['Captured', 'Refund Pending', 'Refunded'].includes(payment.status) && payment.error_code !== 'DUPLICATE_CAPTURE');
    const grossCaptured = validPayments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    const completedRefunds = validPayments.filter(payment => payment.status === 'Refunded')
      .reduce((sum, payment) => sum + (Number(payment.refund_amount) || 0), 0);
    const refund_pending_amount = validPayments.filter(payment => payment.status === 'Refund Pending')
      .reduce((sum, payment) => sum + (Number(payment.refund_amount) || Number(payment.amount) || 0), 0);
    const captured_payment_volume = Math.max(0, Math.round((grossCaptured - completedRefunds) * 100) / 100);
    return {
      total_farmers: db.users.filter(u => u.role === 'Farmer').length,
      total_owners: db.users.filter(u => u.role === 'Owner').length,
      total_operators: db.users.filter(u => u.role === 'Operator').length,
      total_equipment: total_listings,
      active_rentals: db.bookings.filter(b => b.status === 'In Progress').length,
      completed_rentals: db.bookings.filter(b => b.status === 'Completed' || b.status === 'Closed').length,
      total_revenue: 0,
      platform_revenue_available: false,
      captured_payment_volume,
      refund_pending_amount,
      escrow_held: 0,
      payout_integration_available: false,
      equipment_utilization_rate: utilization_rate,
      pending_verifications: db.equipment.filter(e => e.approval_status === 'Pending').length,
      open_tickets: db.tickets.filter(t => t.status === 'Open').length
    };
  }

  // 15.5 AI Equipment & Operator Matching
  if (cleanEndpoint === '/api/ai/match/' && method === 'POST') {
    const farming_op = body.farming_operation || 'Land Preparation';
    const req_operator = body.requires_operator !== false;
    const dur_hours = parseFloat(body.duration_hours || body.duration || 4.0);
    const farmer_lat = parseFloat(body.farmer_lat || body.latitude || 18.5204);
    const farmer_lng = parseFloat(body.farmer_lng || body.longitude || 73.8567);

    const availableEquipment = db.equipment.filter(e => e.is_available !== false && e.approval_status === 'Approved');
    const matchedOps = (db.operator_profiles || []).filter(o => o.verification_status === 'Verified' && o.is_available !== false);

    const recommendations = availableEquipment.map((equip, idx) => {
      const dist = Math.round((Math.sqrt(Math.pow(farmer_lat - (equip.location_latitude || 18.52), 2) + Math.pow(farmer_lng - (equip.location_longitude || 73.85), 2)) * 111) * 10) / 10;
      const baseCost = parseFloat(equip.rental_price_per_hour || 600) * dur_hours;
      const op = matchedOps[idx % matchedOps.length] || null;
      const opRate = op ? parseFloat(op.hourly_compensation_rate || 250) : 250;
      const opCost = req_operator ? opRate * dur_hours : 0;
      const transportCost = Math.round(Math.max(200, dist * 20));
      const totalCost = baseCost + opCost + transportCost;

      const taskScore = 28.0;
      const conditionScore = 14.0;
      const proxScore = Math.max(5, Math.round(20 - dist * 0.5));
      const opScore = req_operator && op ? 18.0 : 10.0;
      const budgetScore = 14.0;
      const overall = Math.round((taskScore + conditionScore + proxScore + opScore + budgetScore) * 10) / 10;

      return {
        equipment: {
          id: equip.id,
          title: equip.title,
          category: equip.category,
          description: equip.description,
          rental_price_per_hour: equip.rental_price_per_hour,
          location_latitude: equip.location_latitude,
          location_longitude: equip.location_longitude,
          address: equip.address,
          image_url: equip.image_url,
          is_verified: equip.is_verified,
          fuel_efficiency: equip.fuel_efficiency || '4.5 L/hr',
          sensor_health: {
            temperature: 78.5,
            vibration: 'Normal',
            oil_level: 'Optimal'
          },
          owner: {
            id: equip.owner,
            username: equip.owner_name || 'Owner',
            phone: equip.owner_phone || '+919876543212',
            reliability_score: 4.8
          }
        },
        operator: req_operator && op ? {
          operator_id: op.id,
          user_id: op.user_id,
          full_name: op.full_name || 'Verified Operator',
          username: op.username || 'operator',
          phone: op.phone || '+919876543213',
          experience_years: op.experience_years || 5,
          supported_machinery: op.supported_machinery || ['Tractor', 'Harvester'],
          reliability_score: 4.8,
          hourly_rate: opRate,
          distance_to_pickup_km: Math.round(dist * 0.4 * 10) / 10,
          suitability_score: opScore,
          status: 'Eligible and Available'
        } : null,
        match_metrics: {
          overall_score: overall,
          task_score: taskScore,
          condition_score: conditionScore,
          proximity_score: proxScore,
          operator_score: opScore,
          budget_score: budgetScore,
          suitability_label: overall >= 80 ? 'High Match' : 'Good Match'
        },
        estimated_costs: {
          base_rental: baseCost,
          operator_charges: opCost,
          transport_charges: transportCost,
          total_estimated_cost: totalCost,
          currency: 'INR'
        },
        distance_km: dist,
        start_date: body.start_date || new Date().toISOString(),
        end_date: body.end_date || new Date(Date.now() + 4 * 3600000).toISOString(),
        recommendation_reasons: [
          `Optimal match for ${farming_op} fieldwork`,
          `Nearby machine (${dist} km away; low transport cost)`,
          `Verified machine with optimal IoT sensor health`,
          ...(req_operator && op ? [`Qualified operator ${op.full_name || op.username} available`] : [])
        ]
      };
    });

    recommendations.sort((a, b) => b.match_metrics.overall_score - a.match_metrics.overall_score);

    return {
      total_evaluated: availableEquipment.length,
      eligible_count: recommendations.length,
      farming_operation: farming_op,
      crop_type: body.crop_type,
      land_size_acres: body.land_size || 2.0,
      duration_hours: dur_hours,
      requires_operator: req_operator,
      recommendations
    };
  }

  // 16. AI Suitability recommendation local calculation
  if (cleanEndpoint === '/api/ai/recommend/' && method === 'POST') {
    const baseRates = {
      Paddy: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 2000, hours: 1.5 },
      Wheat: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 1800, hours: 1.2 },
      Sugarcane: { Harvesting: "Other Agricultural Machinery", Sowing: "Seeder", Tilling: "Tractor", Spraying: "Sprayer", price: 2500, hours: 2.5 },
      Cotton: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 2200, hours: 1.8 },
      Maize: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 1750, hours: 1.5 },
      Vegetables: { Harvesting: "Other Agricultural Machinery", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 950, hours: 1.0 }
    };
    const mapping = baseRates[body.crop_type] || baseRates["Paddy"];
    const equipment = mapping[body.task_type] || "Tractor";
    const hours = Math.max(1, (mapping.hours || 1.5) * parseFloat(body.land_size || 5));
    const cost = Math.round(hours * (mapping.price || 800));

    return {
      recommended_category: equipment,
      confidence_score: 0.92,
      estimated_hours: hours,
      estimated_rental_cost: cost
    };
  }

  // 17. AI price prediction
  if (cleanEndpoint === '/api/ai/predict-price/' && method === 'POST') {
    const baseRates = {
      Tractor: 1500,
      Harvester: 2200,
      Rotavator: 900,
      Seeder: 750,
      Sprayer: 350,
      "Crop Protection Equipment": 450,
      "Other Agricultural Machinery": 1200
    };
    const base = baseRates[body.equipment_type] || 800;
    const demandMult = body.demand === 'High' ? 1.25 : body.demand === 'Low' ? 0.85 : 1.0;
    const seasonMult = body.season === 'Harvesting' ? 1.25 : body.season === 'Sowing' ? 1.15 : 0.85;
    const recommended = base * demandMult * seasonMult;
    return {
      min_price: Math.round(recommended * 0.85 / 10) * 10,
      recommended_price: Math.round(recommended / 10) * 10,
      max_price: Math.round(recommended * 1.20 / 10) * 10
    };
  }

  // 18. AI Voice parameters parsing (supporting Tamil, Hindi, Telugu, Malayalam, Kannada)
  if (cleanEndpoint === '/api/ai/voice-booking/' && method === 'POST') {
    const text = body.text.toLowerCase();
    let equipment_type = "Tractor";
    if (text.includes("harvester") || text.includes("aruvada") || text.includes("harvest") || text.includes("कटाई") || text.includes("కోత") || text.includes("കൊയ്ത്ത്") || text.includes("ಕೋಯ್ಲು")) equipment_type = "Harvester";
    else if (text.includes("rotavator") || text.includes("rotavater") || text.includes("uzhuvu") || text.includes("रोटावेटर") || text.includes("రోటవేటర్") || text.includes("റോട്ടവേറ്റർ") || text.includes("ರೋಟಾವೇಟರ್")) equipment_type = "Rotavator";
    else if (text.includes("seeder") || text.includes("seed") || text.includes("vithai") || text.includes("सीडर") || text.includes("బువై") || text.includes("बुवाई") || text.includes("സീഡർ") || text.includes("സೀಡರ್")) equipment_type = "Seeder";
    else if (text.includes("sprayer") || text.includes("spray") || text.includes("marundhu") || text.includes("छिड़काव") || text.includes("స్ప్రే") || text.includes("തളിക്കാൻ") || text.includes("ಸಿಂಪಡಣೆ")) equipment_type = "Sprayer";

    let location = "Coimbatore";
    if (text.includes("salem")) location = "Salem";
    else if (text.includes("tiruppur") || text.includes("tirupur")) location = "Tiruppur";
    else if (text.includes("pollachi")) location = "Pollachi";
    else if (text.includes("delhi")) location = "Delhi";
    else if (text.includes("bengaluru")) location = "Bengaluru";

    let booking_date = new Date().toISOString().split('T')[0];
    if (text.includes("naalai") || text.includes("tomorrow") || text.includes("कल") || text.includes("ரேపు") || text.includes("നാളെ") || text.includes("ನಾಳೆ")) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      booking_date = tomorrow.toISOString().split('T')[0];
    } else if (text.includes("matra naal") || text.includes("day after") || text.includes("परसों") || text.includes("ఎల్లుండి") || text.includes("മറ്റന്നാൾ") || text.includes("ನಾಡಿದ್ದು")) {
      const dayAfter = new Date();
      dayAfter.setDate(dayAfter.getDate() + 2);
      booking_date = dayAfter.toISOString().split('T')[0];
    }

    const rates = { Tractor: 1500, Harvester: 2200, Rotavator: 900, Seeder: 750, Sprayer: 350 };
    const rate = rates[equipment_type] || 600;

    return {
      equipment_type,
      location,
      booking_date,
      estimated_price_per_hour: rate
    };
  }

  // 19. AI Assistant chat
  if (cleanEndpoint === '/api/ai/chat/' && method === 'POST') {
    const text = body.message.toLowerCase();
    let reply = "Hello! I am AgriRent's AI assistant. I can help you find suitable farm machinery, predict optimal rent prices, or help you with your booking issues. How can I help you today?";
    if (text.includes("tractor") || text.includes("harvester") || text.includes("rotavator") || text.includes("machine") || text.includes("rent")) {
      reply = "We have high-quality machinery listed in Coimbatore, Salem, and Tiruppur, including John Deere Tractors (₹1500/day) and Kubota Harvesters (₹2200/day). You can search them in our Machinery Directory and book directly!";
    } else if (text.includes("price") || text.includes("predict") || text.includes("cost")) {
      reply = "Our Price Predictor uses market demand, crop seasons, and machine types to recommend the most optimal rent rate to owners and farmers. This ensures fair pricing for everyone!";
    } else if (text.includes("support") || text.includes("help") || text.includes("issue")) {
      reply = "If you are facing any payment or verification issues, please head to the Support Center from the top bar to raise a complaint ticket. Our Admin team will resolve it instantly.";
    }
    return { reply };
  }

  // 20. Weather Advisory Forecast (Dynamic Calendar & Coordinates)
  if (cleanEndpoint.startsWith('/api/weather') && method === 'GET') {
    const urlObj = new URL(cleanEndpoint, 'http://localhost');
    const qLat = parseFloat(urlObj.searchParams.get('lat') || urlObj.searchParams.get('latitude') || '18.5204');
    const qLng = parseFloat(urlObj.searchParams.get('lng') || urlObj.searchParams.get('longitude') || '73.8567');
    let qLoc = urlObj.searchParams.get('location') || urlObj.searchParams.get('address');

    if (!qLoc) {
      if (Math.abs(qLat - 18.5204) < 1.0) qLoc = "Pune, Maharashtra";
      else if (Math.abs(qLat - 11.0168) < 1.0) qLoc = "Coimbatore, Tamil Nadu";
      else qLoc = `Agri Zone (${qLat.toFixed(2)}°N, ${qLng.toFixed(2)}°E)`;
    }

    const today = new Date();
    const conditions = [
      { cond: "Sunny", rain: 10, temp: 31 },
      { cond: "Partly Cloudy", rain: 20, temp: 32 },
      { cond: "Scattered Showers", rain: 60, temp: 29 },
      { cond: "Clear Skies", rain: 5, temp: 33 },
      { cond: "Overcast", rain: 40, temp: 30 }
    ];

    const forecast = [];
    const recommended_dates = [];
    let highRainDay = null;

    for (let i = 0; i < 5; i++) {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      const dayLabel = i === 0 ? "Today" : (i === 1 ? "Tomorrow" : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
      const c = conditions[i % conditions.length];
      forecast.push({
        day: dayLabel,
        date: d.toISOString().split('T')[0],
        temp: c.temp,
        condition: c.cond,
        rain_chance: c.rain
      });
      if (c.rain < 35) recommended_dates.push(dayLabel);
      if (c.rain >= 60 && !highRainDay) highRainDay = dayLabel;
    }

    return {
      location: qLoc,
      latitude: qLat,
      longitude: qLng,
      forecast: forecast,
      rainfall_warning: highRainDay 
        ? `Precipitation Alert on ${highRainDay}: Saturated soil expected; reschedule chemical sprays or seeder operations.`
        : "Optimal Agronomic Window: Low rainfall risk across 5-day cycle. Suitable for rotavator and seeders.",
      recommended_booking_dates: recommended_dates.length > 0 ? recommended_dates : [forecast[0].day],
      crop_cycle_recommendation: `Dynamic advisory for ${qLoc}: Seasonal agronomic conditions favor machinery deployment for soil prep & harvest operations.`
    };
  }

  // 21. Government Subsidies & Schemes
  if (cleanEndpoint === '/api/govt-schemes/') {
    if (method === 'GET') {
      return {
        schemes: [
          {
            id: 1,
            title: "Sub-Mission on Agricultural Mechanization (SMAM)",
            subsidy: "40% - 50% subsidy for purchasing tractors, power tillers, and seed drills",
            eligibility: "Small and marginal farmers holding valid land records",
            status: "Active"
          },
          {
            id: 2,
            title: "PM-KUSUM Scheme (Solar Pump Subsidy)",
            subsidy: "Up to 60% financial assistance for solar agriculture pump installations",
            eligibility: "Individual farmers, cooperatives, and village councils",
            status: "Active"
          },
          {
            id: 3,
            title: "Tractor & Rotavator Subsidy (Tamil Nadu Govt)",
            subsidy: "₹35,000 to ₹85,000 flat subsidy based on machinery HP capacity",
            eligibility: "Registered farmers in Tamil Nadu state portal",
            status: "Active"
          }
        ],
        farmer_benefits: {
          subsidy_availed_ytd: 42000.00,
          active_applications: 1,
          benefit_tier: "Gold Category Farmer"
        }
      };
    }
    if (method === 'POST') {
      const annual_income = parseFloat(body.annual_income || 0.0);
      const land_size = parseFloat(body.land_size || 0.0);
      const machinery_cost = parseFloat(body.machinery_cost || 0.0);
      
      const eligible = annual_income >= 100000.0 && land_size >= 1.0;
      const max_loan_amount = eligible ? Math.min(machinery_cost * 0.85, annual_income * 2.5) : 0.0;
      
      return {
        eligible,
        max_loan_amount: Math.round(max_loan_amount),
        interest_rate_percent: 7.4,
        repayment_years: 5,
        subsidy_eligible_amount: eligible ? Math.round(machinery_cost * 0.4) : 0.0,
        message: "Loan eligibility checked successfully via AgriRent AI integration module."
      };
    }
  }

  // 22. Damage evidence endpoint is participant-scoped and explicitly not implemented.
  if (cleanEndpoint.startsWith('/api/bookings/') && cleanEndpoint.endsWith('/damage/') && method === 'POST') {
    const id = parseInt(cleanEndpoint.split('/')[3]);
    const booking = db.bookings.find(item => Number(item.id) === id);
    if (!booking) throw new Error('Booking not found.');
    const isParticipant = currentUser?.role === 'Admin' ||
      (currentUser?.role === 'Farmer' && Number(booking.farmer) === Number(currentUser.id)) ||
      (currentUser?.role === 'Owner' && Number(booking.equipment_details?.owner) === Number(currentUser.id));
    if (!isParticipant) throw new Error('Only a booking participant or an Admin can access damage evidence.');
    throw new Error('Automated image-based damage assessment is not implemented. No images were validated, no assessment was saved, and no repair cost or insurance claim was calculated.');
  }

  // Ensure mock db arrays exist
  if (!db.operator_profiles) db.operator_profiles = [];
  if (!db.operator_assignments) db.operator_assignments = [];

  // --- OPERATOR MOCK ENDPOINTS ---

  // Operator Profile GET / PUT
  if (cleanEndpoint === '/api/operator/profile/' && method === 'GET') {
    let profile = db.operator_profiles.find(p => p.user_id === (currentUser?.id || 4));
    if (!profile) {
      profile = {
        id: db.operator_profiles.length + 1,
        user_id: currentUser ? currentUser.id : 4,
        username: currentUser ? currentUser.username : 'operator',
        full_name: currentUser ? currentUser.username.toUpperCase() : 'Operator',
        phone: currentUser ? currentUser.phone_number : '+919876543213',
        experience_years: 5,
        skills: ['Tractor Operation', 'Harvester Operation'],
        supported_machinery: ['Tractor', 'Harvester'],
        service_area: 'Coimbatore Rural',
        service_radius_km: 30.0,
        current_latitude: 11.0250,
        current_longitude: 76.9620,
        working_hours: '06:00 AM - 07:30 PM',
        is_available: true,
        current_work_status: 'Available',
        verification_status: 'Verified',
        verification_notes: 'All licenses verified.',
        license_number: 'DL-TN-38-20180092',
        document_url: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&q=80&w=600',
        hourly_compensation_rate: 280.00,
        total_jobs_completed: 12,
        reliability_score: 4.9,
        aadhaar_kyc_status: 'Verified'
      };
      db.operator_profiles.push(profile);
      saveMockDB(db);
    }
    return profile;
  }

  if (cleanEndpoint === '/api/operator/profile/' && method === 'PUT') {
    let profile = db.operator_profiles.find(p => p.user_id === (currentUser?.id || 4));
    if (!profile) {
      profile = { id: db.operator_profiles.length + 1, user_id: currentUser?.id || 4, ...body };
      db.operator_profiles.push(profile);
    } else {
      Object.assign(profile, body);
    }
    saveMockDB(db);
    return profile;
  }

  // Operator availability requires a fresh, explicitly supplied location when going online.
  if (cleanEndpoint === '/api/operator/availability/' && (method === 'PATCH' || method === 'POST')) {
    if (currentUser?.role !== 'Operator') throw new Error('Only Operator accounts can change operator availability.');
    const profile = db.operator_profiles.find(item => item.user_id === currentUser.id);
    if (!profile) throw new Error('Operator profile not found.');
    const goingOnline = body.is_online === undefined ? null : parseMockBoolean(body.is_online, 'is_online');
    const hasLatitude = body.current_latitude !== undefined && body.current_latitude !== null && String(body.current_latitude).trim() !== '';
    const hasLongitude = body.current_longitude !== undefined && body.current_longitude !== null && String(body.current_longitude).trim() !== '';
    const coordinatesSupplied = hasLatitude || hasLongitude;
    if (goingOnline === true && (!hasLatitude || !hasLongitude)) {
      throw new Error('A fresh latitude and longitude are required when going online.');
    }
    if (coordinatesSupplied) {
      if (!hasLatitude || !hasLongitude) throw new Error('Both current_latitude and current_longitude are required.');
      profile.current_latitude = finiteNumber(body.current_latitude, 'current_latitude', -90, 90);
      profile.current_longitude = finiteNumber(body.current_longitude, 'current_longitude', -180, 180);
    }
    if (goingOnline !== null) {
      profile.is_online = goingOnline;
      if (goingOnline) {
        profile.is_available = true;
        if (profile.current_work_status === 'Offline') profile.current_work_status = 'Available';
      } else {
        profile.is_available = false;
        profile.current_work_status = 'Offline';
      }
    }
    if (body.is_available !== undefined) {
      profile.is_available = parseMockBoolean(body.is_available, 'is_available');
      profile.current_work_status = profile.is_available ? 'Available' : 'Offline';
    }
    if (body.current_work_status) profile.current_work_status = body.current_work_status;
    profile.last_seen_at = new Date().toISOString();
    saveMockDB(db);
    return profile;
  }

  // Nearby operator discovery mirrors the backend's role, location, and privacy rules.
  if (cleanEndpoint === '/api/operator/nearby/' && method === 'GET') {
    if (!['Farmer', 'Owner', 'Admin'].includes(currentUser?.role)) {
      throw new Error('Only Farmers, Owners, or Admins can search operators.');
    }
    const lat = Number(queryParams.latitude);
    const lng = Number(queryParams.longitude);
    const radius = Number(queryParams.radius === undefined ? 50 : queryParams.radius);
    if (queryParams.latitude === undefined || queryParams.longitude === undefined ||
        !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180 ||
        !Number.isFinite(radius) || radius < 0 || radius > 500) {
      throw new Error('Valid latitude, longitude, and radius are required; no default location is assumed.');
    }
    const category = String(queryParams.category || '');
    return (db.operator_profiles || [])
      .filter(profile => profile.verification_status === 'Verified' && profile.is_online && profile.is_available)
      .map(profile => ({ profile, distance: distanceKm(lat, lng, profile.current_latitude, profile.current_longitude) }))
      .filter(({ profile, distance }) => distance <= Math.min(radius, Number(profile.service_radius_km || 0)) &&
        (!category || (profile.supported_machinery || []).includes(category)))
      .sort((left, right) => left.distance - right.distance)
      .map(({ profile, distance }) => ({
        id: profile.id,
        name: profile.full_name || profile.username,
        rating: profile.reliability_score || 0,
        is_online: Boolean(profile.is_online),
        is_available: Boolean(profile.is_available),
        work_status: profile.current_work_status || 'Available',
        distance_km: Math.round(distance * 10) / 10,
        supported_machinery: profile.supported_machinery || [],
        experience_years: profile.experience_years || 0
      }));
  }

  // Machine Owner request operator for booking
  if (cleanEndpoint.startsWith('/api/operator/request/') && method === 'POST') {
    const bId = parseInt(cleanEndpoint.split('/')[4]);
    const booking = db.bookings.find(b => b.id === bId);
    if (!booking) throw new Error("Booking not found.");
    booking.requires_operator = true;

    let opProfile = db.operator_profiles.find(p => p.is_online && p.verification_status === 'Verified') || db.operator_profiles[0];
    const newAssign = {
      id: (db.operator_assignments?.length || 0) + 1,
      booking: booking.id,
      booking_id: booking.id,
      operator: opProfile.id,
      operator_name: opProfile.full_name,
      operator_username: opProfile.username,
      operator_phone: opProfile.phone,
      operator_rating: opProfile.reliability_score,
      status: 'REQUESTED',
      compensation_amount: 650.00,
      pickup_latitude: booking.equipment_details?.location_latitude || 11.0168,
      pickup_longitude: booking.equipment_details?.location_longitude || 76.9558,
      pickup_address: booking.equipment_details?.address || "Coimbatore, Tamil Nadu",
      destination_latitude: 10.9850,
      destination_longitude: 76.9750,
      destination_address: "Farmer Field, Coimbatore Rural",
      current_operator_lat: opProfile.current_latitude,
      current_operator_lng: opProfile.current_longitude,
      estimated_travel_distance_km: 7.2,
      estimated_arrival_minutes: 18,
      expires_at: new Date(Date.now() + 15 * 60000).toISOString(),
      farmer_name: booking.farmer_name,
      owner_name: booking.equipment_details?.owner_name || "owner",
      machine_title: booking.equipment_details?.title,
      machine_category: booking.equipment_details?.category,
      machine_image: booking.equipment_details?.image_url,
      start_date: booking.start_date,
      end_date: booking.end_date,
      requested_at: new Date().toISOString()
    };
    db.operator_assignments.push(newAssign);
    saveMockDB(db);
    return newAssign;
  }

  // Operator Dashboard
  if (cleanEndpoint === '/api/operator/dashboard/' && method === 'GET') {
    let profile = db.operator_profiles.find(p => p.user_id === (currentUser?.id || 4));
    if (!profile) {
      profile = {
        id: 1, user_id: currentUser?.id || 4, username: currentUser?.username || 'operator',
        full_name: 'Ramesh Kumar', phone: '+919876543213', experience_years: 6,
        skills: ['Tractor Operation', 'Harvester Operation'],
        supported_machinery: ['Tractor', 'Harvester'],
        service_area: 'Coimbatore & Tiruppur Rural',
        service_radius_km: 35.0,
        current_latitude: 11.0250, current_longitude: 76.9620,
        working_hours: '06:00 AM - 07:30 PM',
        is_available: true, current_work_status: 'Available',
        verification_status: 'Verified',
        license_number: 'DL-TN-38-20180092',
        hourly_compensation_rate: 280.00,
        total_jobs_completed: 14,
        reliability_score: 4.9,
        aadhaar_kyc_status: 'Verified'
      };
      db.operator_profiles.push(profile);
    }

    const allJobs = db.operator_assignments.filter(j => j.operator === profile.id || j.operator_username === (currentUser?.username || 'operator'));
    const newRequests = allJobs.filter(j => j.status === 'REQUESTED');
    const activeJobs = allJobs.filter(j => ['ACCEPTED', 'TRAVELLING_TO_PICKUP', 'ARRIVED_AT_PICKUP', 'MACHINE_COLLECTED', 'TRAVELLING_TO_FARM', 'ARRIVED_AT_FARM', 'IN_PROGRESS'].includes(j.status));
    const upcomingJobs = allJobs.filter(j => j.status === 'ACCEPTED');
    const completedJobs = allJobs.filter(j => j.status === 'COMPLETED');
    const historyJobs = allJobs.filter(j => ['COMPLETED', 'REJECTED', 'CANCELLED'].includes(j.status));

    const completedCompensationPending = completedJobs.reduce((acc, curr) => acc + (parseFloat(curr.compensation_amount) || 0), 0);

    const userNotifs = (db.notifications || []).filter(n => n.user === (currentUser?.id || 4));

    return {
      profile,
      summary: {
        total_jobs_completed: completedJobs.length + (profile.total_jobs_completed || 14),
        active_jobs_count: activeJobs.length,
        upcoming_jobs_count: upcomingJobs.length,
        pending_requests_count: newRequests.length,
        total_earnings: 0,
        settled_earnings: 0,
        completed_compensation_pending_settlement: completedCompensationPending,
        pending_earnings: completedCompensationPending,
        payout_integration_available: false,
        acceptance_rate: 96.5,
        completion_rate: 100.0,
        total_hours_worked: 78.0,
        total_distance_covered: 142.5,
        rating: profile.reliability_score || 4.9,
        verification_status: profile.verification_status,
        is_available: profile.is_available,
        current_work_status: profile.current_work_status
      },
      new_requests: newRequests,
      active_jobs: activeJobs,
      upcoming_jobs: upcomingJobs,
      completed_jobs: completedJobs,
      history_jobs: historyJobs,
      notifications: userNotifs,
      nearby_available_jobs: [
        {
          booking_id: 101,
          machine_title: "Mahindra 575 DI Tractor",
          category: "Tractor",
          machine_image: "https://images.unsplash.com/photo-1592878904946-b3cd8ae243d0?auto=format&fit=crop&q=80&w=600",
          farmer_name: "farmer3",
          owner_name: "owner",
          pickup_address: "Annur, Coimbatore",
          distance_km: 7.2,
          start_date: new Date(Date.now() + 86400000).toISOString(),
          end_date: new Date(Date.now() + 172800000).toISOString()
        }
      ]
    };
  }

  // Operator Accept Job
  if (cleanEndpoint.startsWith('/api/operator/jobs/') && cleanEndpoint.endsWith('/accept/') && method === 'POST') {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const job = db.operator_assignments.find(j => j.id === id);
    if (!job) throw new Error("Job assignment not found.");

    job.status = 'ACCEPTED';
    job.accepted_at = new Date().toISOString();
    job.estimated_arrival_minutes = job.estimated_arrival_minutes || 20;

    // Link booking
    const booking = db.bookings.find(b => b.id === job.booking || b.id === job.booking_id);
    if (booking) {
      booking.operator_assigned = currentUser?.id || 4;
      booking.requires_operator = true;
    }

    db.notifications.push({
      id: db.notifications.length + 1,
      user: job.owner_id || 2,
      content: `Operator ${currentUser?.username || 'operator'} accepted booking #${job.booking_id}. Arriving to collect machine in ~${job.estimated_arrival_minutes} mins.`,
      is_read: false,
      created_at: new Date().toISOString()
    });

    db.notifications.push({
      id: db.notifications.length + 1,
      user: job.farmer_id || 1,
      content: `Operator ${currentUser?.username || 'operator'} is assigned to your booking #${job.booking_id}.`,
      is_read: false,
      created_at: new Date().toISOString()
    });

    saveMockDB(db);
    return job;
  }

  // Operator Reject Job
  if (cleanEndpoint.startsWith('/api/operator/jobs/') && cleanEndpoint.endsWith('/reject/') && method === 'POST') {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const job = db.operator_assignments.find(j => j.id === id);
    if (job) {
      job.status = 'REJECTED';
      job.rejected_at = new Date().toISOString();
      job.rejection_reason = body.reason || 'Declined by operator';
      saveMockDB(db);
      return { message: "Job rejected successfully.", assignment_id: job.id, status: 'REJECTED' };
    }
    throw new Error("Job assignment not found.");
  }

  // Operator Status Transition
  if (cleanEndpoint.startsWith('/api/operator/jobs/') && cleanEndpoint.endsWith('/status/') && (method === 'PATCH' || method === 'POST')) {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const job = db.operator_assignments.find(j => j.id === id);
    if (!job) throw new Error("Job assignment not found.");

    const oldStatus = job.status;
    const targetStatus = body.status;
    job.status = targetStatus;
    if (body.note) job.status_notes = body.note;

    if (body.latitude && body.longitude) {
      job.current_operator_lat = parseFloat(body.latitude);
      job.current_operator_lng = parseFloat(body.longitude);
    }

    if (!job.status_history) job.status_history = [];
    job.status_history.push({
      id: job.status_history.length + 1,
      from_status: oldStatus,
      to_status: targetStatus,
      recorded_at: new Date().toISOString(),
      note: body.note || ''
    });

    if (targetStatus === 'MACHINE_COLLECTED') {
      job.machine_collected_at = new Date().toISOString();
    } else if (targetStatus === 'ARRIVED_AT_FARM') {
      job.farm_arrival_at = new Date().toISOString();
    } else if (targetStatus === 'IN_PROGRESS') {
      job.work_started_at = new Date().toISOString();
      const booking = db.bookings.find(b => b.id === (job.booking || job.booking_id));
      if (booking) booking.status = 'In Progress';
    } else if (targetStatus === 'COMPLETED') {
      job.completed_at = new Date().toISOString();
      const booking = db.bookings.find(b => b.id === (job.booking || job.booking_id));
      if (booking) {
        booking.status = 'Completed';
        booking.escrow_status = 'N/A';
      }
    }

    saveMockDB(db);
    return job;
  }

  // Operator GPS location update
  if (cleanEndpoint.startsWith('/api/operator/jobs/') && cleanEndpoint.endsWith('/location/') && method === 'POST') {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const job = db.operator_assignments.find(j => j.id === id);
    if (job) {
      job.current_operator_lat = parseFloat(body.latitude);
      job.current_operator_lng = parseFloat(body.longitude);
      job.estimated_arrival_minutes = Math.max(1, (job.estimated_arrival_minutes || 10) - 1);
      saveMockDB(db);
      return {
        assignment_id: job.id,
        status: job.status,
        current_lat: job.current_operator_lat,
        current_lng: job.current_operator_lng,
        estimated_arrival_minutes: job.estimated_arrival_minutes
      };
    }
    throw new Error("Job not found.");
  }

  // Operator Tracking endpoint
  if (cleanEndpoint.startsWith('/api/operator/jobs/') && cleanEndpoint.endsWith('/tracking/') && method === 'GET') {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const job = db.operator_assignments.find(j => j.id === id);
    if (job) {
      return {
        assignment_id: job.id,
        booking_id: job.booking_id || job.booking,
        status: job.status,
        machine_title: job.machine_title || "John Deere Tractor",
        operator: {
          name: job.operator_name || "Ramesh Kumar",
          phone: job.operator_phone || "+919876543213",
          rating: 4.9,
          current_latitude: job.current_operator_lat || 11.0250,
          current_longitude: job.current_operator_lng || 76.9620
        },
        pickup: {
          address: job.pickup_address || "Coimbatore, Tamil Nadu",
          latitude: job.pickup_latitude || 11.0168,
          longitude: job.pickup_longitude || 76.9558,
          owner_name: job.owner_name || "owner",
          owner_phone: job.owner_phone || "+919876543212"
        },
        destination: {
          address: job.destination_address || "Farmer Field, Pollachi Road, Coimbatore",
          latitude: job.destination_latitude || 10.9850,
          longitude: job.destination_longitude || 76.9750,
          farmer_name: job.farmer_name || "farmer",
          farmer_phone: job.farmer_phone || "+919876543211"
        },
        eta: {
          distance_km: job.estimated_travel_distance_km || 6.4,
          minutes: job.estimated_arrival_minutes || 15,
          timestamp: new Date(Date.now() + 15 * 60000).toISOString()
        },
        milestones: {
          requested_at: job.requested_at,
          accepted_at: job.accepted_at,
          pickup_arrival_at: job.pickup_arrival_at,
          machine_collected_at: job.machine_collected_at,
          farm_arrival_at: job.farm_arrival_at,
          work_started_at: job.work_started_at,
          completed_at: job.completed_at
        }
      };
    }
    throw new Error("Job not found.");
  }

  // Admin Operator Verifications list & update
  if (cleanEndpoint === '/api/operator/verifications/' && method === 'GET') {
    return db.operator_profiles || [];
  }

  if (cleanEndpoint.startsWith('/api/operator/verifications/') && method === 'POST') {
    const id = parseInt(cleanEndpoint.split('/')[4]);
    const op = db.operator_profiles.find(p => p.id === id);
    if (op) {
      op.verification_status = body.verification_status || 'Verified';
      op.verification_notes = body.verification_notes || 'Approved by Admin';
      saveMockDB(db);
      return op;
    }
    throw new Error("Operator profile not found.");
  }


  // Ensure payments mock array
  if (!db.payment_transactions) db.payment_transactions = [];

  // 23. Razorpay Create Order Mock
  if (cleanEndpoint === '/api/payments/razorpay/order/' && method === 'POST') {
    const booking = db.bookings.find(b => b.id === parseInt(body.booking_id));
    if (!booking) throw new Error("Booking not found.");

    const orderId = `order_mock_${Math.random().toString(36).substring(2, 12)}`;
    booking.razorpay_order_id = orderId;

    const tx = {
      id: db.payment_transactions.length + 1,
      booking: booking.id,
      farmer: currentUser?.id || 1,
      farmer_name: currentUser?.username || 'farmer',
      equipment_title: booking.equipment_details?.title,
      razorpay_order_id: orderId,
      amount: parseFloat(booking.total_cost),
      currency: 'INR',
      status: 'Pending',
      provider: 'Mock',
      created_at: new Date().toISOString()
    };
    db.payment_transactions.push(tx);
    saveMockDB(db);

    return {
      order_id: orderId,
      provider: 'Mock',
      demo_only: true,
      amount: Math.round(parseFloat(booking.total_cost) * 100),
      amount_in_rupees: parseFloat(booking.total_cost),
      currency: "INR",
      receipt: `rcpt_mock_${booking.id}`,
      booking_id: booking.id,
      equipment_title: booking.equipment_details?.title,
      farmer: {
        name: currentUser?.username || "farmer",
        email: currentUser?.email || "farmer@agrirent.com",
        contact: currentUser?.phone_number || "+919876543211"
      }
    };
  }

  // 24. Razorpay Verify Payment Mock
  if (cleanEndpoint === '/api/payments/razorpay/verify/' && method === 'POST') {
    const booking = db.bookings.find(b => b.id === parseInt(body.booking_id) || b.razorpay_order_id === body.razorpay_order_id);
    if (!booking) throw new Error("Booking not found.");

    booking.payment_status = 'Simulated';
    booking.razorpay_payment_id = body.razorpay_payment_id || `mock_pay_${Math.random().toString(36).substring(2, 12)}`;
    booking.paid_at = null;
    booking.escrow_status = 'N/A';

    let tx = db.payment_transactions.find(t => t.razorpay_order_id === body.razorpay_order_id);
    if (tx) {
      tx.status = 'Simulated';
      tx.razorpay_payment_id = booking.razorpay_payment_id;
      tx.provider = 'Mock';
      tx.error_description = 'Local demo only; no payment-provider capture occurred.';
      tx.updated_at = new Date().toISOString();
    } else {
      tx = {
        id: db.payment_transactions.length + 1,
        booking: booking.id,
        farmer: currentUser?.id || 1,
        farmer_name: currentUser?.username || 'farmer',
        equipment_title: booking.equipment_details?.title,
        razorpay_order_id: body.razorpay_order_id,
        razorpay_payment_id: booking.razorpay_payment_id,
        amount: parseFloat(booking.total_cost),
        currency: 'INR',
        status: 'Simulated',
        provider: 'Mock',
        error_description: 'Local demo only; no payment-provider capture occurred.',
        created_at: new Date().toISOString()
      };
      db.payment_transactions.push(tx);
    }

    db.notifications.push({
      id: db.notifications.length + 1,
      user: currentUser?.id || 1,
      content: `Local demo payment simulation recorded for Booking #${booking.id}. No Razorpay charge was made.`,
      is_read: false,
      created_at: new Date().toISOString()
    });

    saveMockDB(db);
    return {
      status: "success",
      message: "Demo simulation recorded locally; no Razorpay charge was made.",
      demo_only: true,
      booking,
      transaction: tx
    };
  }

  // 25. Payment History Mock for All Roles (Farmer, Owner, Operator, Admin)
  if (cleanEndpoint === '/api/payments/history/' && method === 'GET') {
    if (!currentUser) return db.payment_transactions || [];
    if (currentUser.role === 'Admin') {
      return db.payment_transactions || [];
    } else if (currentUser.role === 'Owner') {
      return (db.payment_transactions || []).filter(t => {
        const b = db.bookings.find(bk => bk.id === t.booking);
        return b?.equipment_details?.owner === currentUser.id;
      });
    } else if (currentUser.role === 'Operator') {
      return (db.payment_transactions || []).filter(t => {
        const b = db.bookings.find(bk => bk.id === t.booking);
        return b?.operator_assigned === currentUser.id;
      });
    } else {
      // Farmer
      return (db.payment_transactions || []).filter(t => t.farmer === currentUser.id);
    }
  }

  // 26. Refunds are never simulated as provider actions in browser-local mode.
  if (cleanEndpoint.startsWith('/api/payments/refund/') && method === 'POST') {
    throw new Error('Refund requests require the configured Django/Razorpay backend; browser-local demo mode cannot issue or confirm refunds.');
  }


  // 27. Nearby Equipment Mock Handler
  if (cleanEndpoint.startsWith('/api/equipment/nearby/') && method === 'GET') {
    const urlObj = new URL('http://localhost' + endpoint);
    const latValue = urlObj.searchParams.get('lat');
    const lngValue = urlObj.searchParams.get('lng');
    if (latValue === null || lngValue === null || !latValue.trim() || !lngValue.trim()) throw new Error('lat and lng are required.');
    const lat = Number(latValue);
    const lng = Number(lngValue);
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) throw new Error('Coordinates are out of range.');
    const radius = parseFloat(urlObj.searchParams.get('radius') || 50);
    const category = (urlObj.searchParams.get('category') || '').toLowerCase();
    const search = (urlObj.searchParams.get('search') || '').toLowerCase();
    const maxPrice = parseFloat(urlObj.searchParams.get('max_price') || 999999);
    const avail = urlObj.searchParams.get('availability') || 'all';

    let list = (db.equipment || []).filter(eq => eq.approval_status === 'Approved' && eq.location_latitude != null && eq.location_longitude != null && String(eq.location_latitude).trim() !== '' && String(eq.location_longitude).trim() !== '' && Number.isFinite(Number(eq.location_latitude)) && Math.abs(Number(eq.location_latitude)) <= 90 && Number.isFinite(Number(eq.location_longitude)) && Math.abs(Number(eq.location_longitude)) <= 180).map(eq => {
      const eqLat = Number(eq.location_latitude);
      const eqLng = Number(eq.location_longitude);
      const dLat = (eqLat - lat) * Math.PI / 180;
      const dLng = (eqLng - lng) * Math.PI / 180;
      const a = Math.sin(dLat/2)**2 + Math.cos(lat*Math.PI/180) * Math.cos(eqLat*Math.PI/180) * Math.sin(dLng/2)**2;
      const dist = Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)) * 10) / 10;
      return {
        ...eq,
        distance_km: dist,
        rental_price_per_day: Math.round(parseFloat(eq.rental_price_per_hour || 1200) * 8),
        effective_available: eq.is_available !== false,
        delivery_charge_estimate: Math.max(150, Math.round(dist * 18))
      };
    });

    if (radius) list = list.filter(e => e.distance_km <= radius);
    if (category && category !== 'all') list = list.filter(e => (e.category || '').toLowerCase() === category);
    if (search) list = list.filter(e => (e.title || '').toLowerCase().includes(search) || (e.description || '').toLowerCase().includes(search));
    if (maxPrice) list = list.filter(e => parseFloat(e.rental_price_per_hour || 0) <= maxPrice);
    if (avail === 'available') list = list.filter(e => e.effective_available);
    if (avail === 'busy') list = list.filter(e => !e.effective_available);

    return {
      farmer_location: { latitude: lat, longitude: lng, radius_km: radius },
      total_found: list.length,
      results: list
    };
  }

  // 28. Validate Cart Booking Mock Handler
  if (cleanEndpoint === '/api/cart/validate/' && method === 'POST') {
    if (!['Farmer', 'Admin'].includes(currentUser?.role)) throw new Error('Only Farmers can validate booking carts.');
    const items = body.items || (body.equipment_id ? [body] : []);
    if (!Array.isArray(items) || !items.length) throw new Error('items must contain at least one booking request.');
    if (items.length > 10) throw new Error('A booking cart can contain at most 10 items.');

    let totalCart = 0;
    let hasUnavailableItems = false;
    const validated = items.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each cart item must be an object.');
      const quoteRequest = { ...body, ...item };
      delete quoteRequest.items;
      const quote = createMockQuote(quoteRequest);
      const validatedItem = buildValidatedCartItem(quote, quoteRequest);
      if (!quote.is_available) hasUnavailableItems = true;
      totalCart += Number(quote.pricing_breakdown.estimated_total);
      return validatedItem;
    });

    return {
      valid: !hasUnavailableItems,
      items: validated,
      total_cart_amount: roundMoney(totalCart),
      currency: 'INR',
      has_conflicts: hasUnavailableItems
    };
  }

  // 29. Equipment Availability Check Mock Handler
  if (cleanEndpoint === '/api/equipment/availability/' && method === 'POST') {
    const eqId = parseInt(body.equipment_id || body.equipment);
    const equip = (db.equipment || []).find(e => e.id === eqId);
    if (!equip || equip.approval_status !== 'Approved') throw new Error('Equipment not found or not approved.');

    const startDt = new Date(body.start_date);
    const endDt = new Date(body.end_date);

    if (isNaN(startDt.getTime()) || isNaN(endDt.getTime()) || endDt <= startDt) {
      return {
        available: false,
        error: 'End date must be strictly after start date.',
        reason: 'INVALID_DATE_RANGE'
      };
    }

    if (!equip.is_available) {
      return {
        available: false,
        equipment_id: equip.id,
        equipment_title: equip.title,
        reason: 'MAINTENANCE_OR_UNAVAILABLE',
        message: 'This machine is currently flagged as unavailable or undergoing maintenance by its owner.'
      };
    }

    const conflicts = (db.bookings || []).filter(b => {
      if (b.equipment !== eqId || ['Rejected', 'Cancelled'].includes(b.status)) return false;
      const bStart = new Date(b.start_date);
      const bEnd = new Date(b.end_date);
      return bStart < endDt && bEnd > startDt;
    });

    const hasConflict = conflicts.length > 0;
    return {
      available: !hasConflict,
      equipment_id: equip.id,
      equipment_title: equip.title,
      start_date: startDt.toISOString(),
      end_date: endDt.toISOString(),
      has_conflict: hasConflict,
      conflicts: conflicts.map(c => ({
        booking_id: c.id,
        start_date: c.start_date,
        end_date: c.end_date,
        status: c.status
      })),
      message: !hasConflict ? "Equipment is fully available for the selected dates." : "Selected dates conflict with existing bookings."
    };
  }

  // 30. Persist a Farmer-owned authoritative pricing quote in mock mode.
  if (cleanEndpoint === '/api/pricing/quote/' && method === 'POST') {
    return createMockQuote(body);
  }
  throw new Error(`Endpoint mock handler not found for: ${method} ${endpoint}`);
};

// --- API FETCH INTERCEPTOR HOOKS ---

// --- API FETCH INTERCEPTOR HOOKS ---

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => getSafeStorageItem('accessToken'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Refresh token rotation handler to prevent infinite loops and handle expiration
  const refreshAuthToken = async () => {
    const refreshToken = getSafeStorageItem('refreshToken');
    if (!refreshToken || refreshToken.startsWith('mock-')) return null;

    try {
      const response = await fetch(`${BACKEND_BASE}/api/auth/refresh/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: refreshToken })
      });

      if (!response.ok) {
        logout();
        return null;
      }

      const data = await response.json();
      if (data.access) {
        setSafeStorageItem('accessToken', data.access);
        setToken(data.access);
        if (data.refresh) {
          setSafeStorageItem('refreshToken', data.refresh);
        }
        return data.access;
      }
    } catch (e) {
      console.warn("Token refresh attempt failed:", e.message);
      logout();
      return null;
    }
    return null;
  };

  const apiFetch = async (endpoint, options = {}) => {
    const isMockExplicit = localStorage.getItem('agrirent_use_mock_mode') === 'true';
    const localToken = getSafeStorageItem('accessToken');

    if (isMockExplicit || (localToken && localToken.startsWith('mock-'))) {
      return await mockApiRouter(endpoint, options);
    }

    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    let activeToken = token || getSafeStorageItem('accessToken');
    if (activeToken) {
      headers['Authorization'] = `Bearer ${activeToken}`;
    }

    try {
      let response = await fetch(`${BACKEND_BASE}${endpoint}`, {
        ...options,
        headers,
      });

      // Handle 401 token expiration by attempting refresh once
      if (response.status === 401 && activeToken && !endpoint.includes('/api/auth/')) {
        const newAccess = await refreshAuthToken();
        if (newAccess) {
          headers['Authorization'] = `Bearer ${newAccess}`;
          response = await fetch(`${BACKEND_BASE}${endpoint}`, {
            ...options,
            headers,
          });
        }
      }

      if (!response.ok) {
        let errData;
        try {
          errData = await response.json();
        } catch {
          errData = { error: `Server returned HTTP ${response.status}: ${response.statusText || 'Error'}` };
        }
        const errorMsg = errData.error || errData.detail || (typeof errData === 'object' ? Object.values(errData).flat().join(' ') : JSON.stringify(errData));
        throw new Error(errorMsg);
      }

      if (response.status === 204) return null;
      return await response.json();
    } catch (e) {
      // Security & Production requirement:
      // Real authentication workflows (register, verify, login, password reset) must NEVER silently failover to mock router.
      // If the real backend is unreachable or down, throw a clear service-unavailable error.
      const isAuthEndpoint = endpoint.startsWith('/api/auth/');
      const isPaymentEndpoint = endpoint.startsWith('/api/payments/');
      const isNetworkFailure = e.name === 'TypeError' || e.message?.toLowerCase().includes('failed to fetch') || e.message?.toLowerCase().includes('network');

      if (isAuthEndpoint && !isMockExplicit && !(localToken && localToken.startsWith('mock-'))) {
        if (isNetworkFailure) {
          throw new Error('AgriRent Backend Server unreachable. Please ensure the local backend server is running on the configured backend origin.', { cause: e });
        }
        throw e;
      }

      // Payment endpoints must never silently fall back to a browser-local success.
      // The mock payment flow is available only when mock mode was explicitly selected above.
      if (isNetworkFailure && isPaymentEndpoint) {
        throw new Error('Payment service is unreachable. No payment was confirmed; check the server and retry.', { cause: e });
      }

      // For non-critical non-auth dashboard browse endpoints (e.g. equipment explore), fallback to local mock engine if remote server is unreachable
      if (isNetworkFailure) {
        console.warn(`[AgriRent API] Remote backend unreachable (${e.message}). Failing over to local mock engine for ${endpoint}`);
        return await mockApiRouter(endpoint, options);
      }

      // If the backend actually responded with an HTTP error (400, 401, 403, 404, etc.), rethrow that error so real validation errors surface
      throw e;
    }
  };

  useEffect(() => {
    const bootstrapAuth = async () => {
      const activeToken = getSafeStorageItem('accessToken');
      if (activeToken) {
        try {
          const profile = await apiFetch('/api/auth/me/');
          setUser(profile);
        } catch (e) {
          console.error("Failed to restore profile session:", e.message);
          logout();
        }
      }
      setLoading(false);
    };
    bootstrapAuth();
  }, []);

  const login = async (emailOrUsername, password) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/login/', {
        method: 'POST',
        body: JSON.stringify({
          identifier: emailOrUsername,
          email: emailOrUsername,
          username: emailOrUsername,
          password
        })
      });
      setSafeStorageItem('accessToken', data.token.access);
      setSafeStorageItem('refreshToken', data.token.refresh);
      setToken(data.token.access);
      setUser(data.user);
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const register = async (username, email, password, role, phone_number) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/register/', {
        method: 'POST',
        body: JSON.stringify({ username, email, password, role, phone_number })
      });
      if (data.token) {
        setSafeStorageItem('accessToken', data.token.access);
        setSafeStorageItem('refreshToken', data.token.refresh);
        setToken(data.token.access);
        setUser(data.user);
      }
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const verifyEmail = async (email, tokenOrCode) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/verify-email/', {
        method: 'POST',
        body: JSON.stringify({
          email,
          token: tokenOrCode,
          otp_code: tokenOrCode
        })
      });
      if (data.token) {
        setSafeStorageItem('accessToken', data.token.access);
        setSafeStorageItem('refreshToken', data.token.refresh);
        setToken(data.token.access);
        setUser(data.user);
      }
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const resendVerificationCode = async (emailOrUsername) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/resend-code/', {
        method: 'POST',
        body: JSON.stringify({
          email: emailOrUsername,
          username: emailOrUsername
        })
      });
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const verifyOtp = verifyEmail;

  const logout = async () => {
    const refreshToken = getSafeStorageItem('refreshToken');
    if (refreshToken && !refreshToken.startsWith('mock-') && !refreshToken.startsWith('sb-')) {
      try {
        await apiFetch('/api/auth/logout/', {
          method: 'POST',
          body: JSON.stringify({ refresh: refreshToken })
        });
      } catch (e) {
        console.warn("Logout server revocation skipped:", e.message);
      }
    }
    removeSafeStorageItem('accessToken');
    removeSafeStorageItem('refreshToken');
    removeSafeStorageItem('agrirent_use_mock_mode');
    setToken(null);
    setUser(null);
    setError(null);
  };

  const forgotPassword = async (emailOrUsername) => {
    try {
      return await apiFetch('/api/auth/forgot-password/', {
        method: 'POST',
        body: JSON.stringify({
          email: emailOrUsername,
          username: emailOrUsername
        })
      });
    } catch (e) {
      throw e;
    }
  };

  const resetPassword = async (emailOrUsername, tokenOrCode, new_password) => {
    try {
      return await apiFetch('/api/auth/reset-password/', {
        method: 'POST',
        body: JSON.stringify({
          email: emailOrUsername,
          username: emailOrUsername,
          token: tokenOrCode,
          otp_code: tokenOrCode,
          new_password
        })
      });
    } catch (e) {
      throw e;
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      token,
      loading,
      error,
      login,
      register,
      verifyEmail,
      verifyOtp,
      resendVerificationCode,
      logout,
      forgotPassword,
      resetPassword,
      apiFetch,
      backendUrl: BACKEND_BASE
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
