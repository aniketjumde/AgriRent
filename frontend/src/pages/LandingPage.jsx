import React, { useState, useEffect } from 'react';
import { Tractor, Sprout, Bot, ShieldCheck, ArrowRight, Star, Sparkles, Mic, MapPin, Search, Compass, RefreshCw } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import MapComponent from '../components/MapComponent';
import VoiceBookingModal from '../components/VoiceBookingModal';

const getFallbackImage = (category) => {
  const cat = String(category || '').trim().toUpperCase();
  const images = {
    TRACTOR: "https://images.unsplash.com/photo-1500937386664-56d1dfef3854?auto=format&fit=crop&q=80&w=600",
    HARVESTER: "https://images.unsplash.com/photo-1595273670150-bd0c3c392e46?auto=format&fit=crop&q=80&w=600",
    ROTAVATOR: "https://images.unsplash.com/photo-1578328819058-b69f3a3b0f6b?auto=format&fit=crop&q=80&w=600",
    SEEDER: "https://images.unsplash.com/photo-1586771107445-d3ca888129ff?auto=format&fit=crop&q=80&w=600",
    SPRAYER: "https://images.unsplash.com/photo-1599940824399-b87987ceb72a?auto=format&fit=crop&q=80&w=600",
    "CROP PROTECTION EQUIPMENT": "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?auto=format&fit=crop&q=80&w=600",
    "OTHER AGRICULTURAL MACHINERY": "https://images.unsplash.com/photo-1589923188900-85dae523342b?auto=format&fit=crop&q=80&w=600"
  };
  const remoteUrl = images[cat] || images.TRACTOR;
  console.log(`[getFallbackImage] Category: "${category}". Resolved remote URL: "${remoteUrl}"`);
  return remoteUrl;
};

const handleImageError = (e, category) => {
  const cat = String(category || '').trim().toUpperCase();
  const localImages = {
    TRACTOR: "/images/tractor.jpg",
    HARVESTER: "/images/harvester.jpg",
    ROTAVATOR: "/images/rotavator.jpg",
    SEEDER: "/images/seeder.jpg",
    SPRAYER: "/images/sprayer.jpg",
    "CROP PROTECTION EQUIPMENT": "/images/cropprotection.jpg",
    "OTHER AGRICULTURAL MACHINERY": "/images/tractor.jpg"
  };
  const localUrl = localImages[cat] || "/images/tractor.jpg";
  
  if (e.target.src.endsWith(localUrl)) {
    console.error(`[handleImageError] Local fallback image "${localUrl}" also failed to load for "${category}"!`);
    e.target.src = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2050/svg' width='120' height='90' viewBox='0 0 120 90'><rect width='100%' height='100%' fill='%23e2e8f0'/><text x='50%' y='50%' dominant-baseline='middle' text-anchor='middle' font-family='sans-serif' font-size='10' fill='%2364748b'>" + category + "</text></svg>";
    return;
  }
  
  console.warn(`[handleImageError] Failed to load remote image for "${category}" (URL: "${e.target.src}"). Falling back to local: "${localUrl}"`);
  e.target.src = localUrl;
};

export default function LandingPage({ onNavigate }) {
  const { t } = useLanguage();
  const { isDarkMode } = useTheme();
  const { apiFetch, token } = useAuth();

  const [listings, setListings] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('');
  
  // Voice Modal launcher
  const [isVoiceOpen, setIsVoiceOpen] = useState(false);

  // AI Recommendation Engine
  const [crop, setCrop] = useState('Paddy');
  const [size, setSize] = useState(5.0);
  const [task, setTask] = useState('Harvesting');
  const [recResult, setRecResult] = useState(null);
  const [recLoading, setRecLoading] = useState(false);

  // AI Price Predictor
  const [priceCategory, setPriceCategory] = useState('Tractor');
  const [priceDemand, setPriceDemand] = useState('Medium');
  const [priceSeason, setPriceSeason] = useState('Harvesting');
  const [priceResult, setPriceResult] = useState(null);
  const [priceLoading, setPriceLoading] = useState(false);

  // Dynamic Landing Page Farm Pin / Geo Location
  const [previewLocation, setPreviewLocation] = useState({
    latitude: 18.5204,
    longitude: 73.8567,
    address: "Pune Agricultural Market Hub, Maharashtra"
  });

  useEffect(() => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setPreviewLocation({
            latitude: parseFloat(pos.coords.latitude.toFixed(4)),
            longitude: parseFloat(pos.coords.longitude.toFixed(4)),
            address: "Your Detected Field Location"
          });
        },
        () => {},
        { timeout: 5000 }
      );
    }
  }, []);

  // Fetch active listings on page load
  useEffect(() => {
    const fetchListings = async () => {
      try {
        const data = await apiFetch('/api/equipment/');
        if (data && data.length > 0) {
          setListings(data);
        }
      } catch (err) {
        console.warn("Could not fetch active listings:", err.message);
        setListings([]);
      }
    };
    fetchListings();
  }, []);

  // Filter listings by category
  const filteredListings = listings.filter(item => {
    return selectedCategory ? item.category === selectedCategory : true;
  });

  // Client-Side AI Suitability Fallback
  const calculateLocalRecommendation = (cropType, landSize, taskType) => {
    const database = {
      Paddy: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 2000, hours: 1.5 },
      Wheat: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 1800, hours: 1.2 },
      Sugarcane: { Harvesting: "Other Agricultural Machinery", Sowing: "Seeder", Tilling: "Tractor", Spraying: "Sprayer", price: 2500, hours: 2.5 },
      Cotton: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 2200, hours: 1.8 },
      Maize: { Harvesting: "Harvester", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 1750, hours: 1.5 },
      Vegetables: { Harvesting: "Other Agricultural Machinery", Sowing: "Seeder", Tilling: "Rotavator", Spraying: "Sprayer", price: 950, hours: 1.0 }
    };

    const mapping = database[cropType] || database["Paddy"];
    const equipment = mapping[taskType] || "Tractor";
    const baseHours = mapping.hours || 1.5;
    const basePrice = mapping.price || 800;

    const totalHours = Math.max(1, baseHours * landSize);
    const cost = Math.round(totalHours * basePrice);

    return {
      recommended_category: equipment,
      confidence_score: 0.92,
      estimated_hours: totalHours,
      estimated_rental_cost: cost
    };
  };

  const handleRecommendationSubmit = async (e) => {
    e.preventDefault();
    setRecLoading(true);
    setRecResult(null);

    // Call API, fallback to client-side math if server is offline
    try {
      if (token) {
        const res = await apiFetch('/api/ai/recommend/', {
          method: 'POST',
          body: JSON.stringify({ crop_type: crop, land_size: size, task_type: task })
        });
        setRecResult(res);
      } else {
        // Run client-side calculation directly for guest preview
        setTimeout(() => {
          const res = calculateLocalRecommendation(crop, size, task);
          setRecResult(res);
          setRecLoading(false);
        }, 800);
        return;
      }
    } catch (err) {
      console.warn("API recommended query failed, running client-side predictor:", err.message);
      const res = calculateLocalRecommendation(crop, size, task);
      setRecResult(res);
    } finally {
      setRecLoading(false);
    }
  };

  // Client-Side AI Price Predictor Fallback
  const calculateLocalPricePrediction = (category, demand, season) => {
    const baseRates = {
      Tractor: 600,
      Harvester: 2000,
      Rotavator: 1000,
      Seeder: 800,
      Sprayer: 400,
      "Crop Protection Equipment": 450,
      "Other Agricultural Machinery": 1200
    };

    const base = baseRates[category] || 700;
    const demandMult = demand === 'High' ? 1.25 : demand === 'Low' ? 0.85 : 1.0;
    const seasonMult = season === 'Harvesting' ? 1.25 : season === 'Sowing' ? 1.15 : 0.85;

    const recommended = base * demandMult * seasonMult;
    return {
      min_price: Math.round(recommended * 0.85 / 10) * 10,
      recommended_price: Math.round(recommended / 10) * 10,
      max_price: Math.round(recommended * 1.20 / 10) * 10
    };
  };

  const handlePricePredictionSubmit = async (e) => {
    e.preventDefault();
    setPriceLoading(true);
    setPriceResult(null);

    try {
      if (token) {
        const res = await apiFetch('/api/ai/predict-price/', {
          method: 'POST',
          body: JSON.stringify({ equipment_type: priceCategory, demand: priceDemand, season: priceSeason })
        });
        setPriceResult(res);
      } else {
        setTimeout(() => {
          const res = calculateLocalPricePrediction(priceCategory, priceDemand, priceSeason);
          setPriceResult(res);
          setPriceLoading(false);
        }, 800);
        return;
      }
    } catch (err) {
      console.warn("API price prediction failed, running client-side price predictor:", err.message);
      const res = calculateLocalPricePrediction(priceCategory, priceDemand, priceSeason);
      setPriceResult(res);
    } finally {
      setPriceLoading(false);
    }
  };

  const handleGuestBook = () => {
    alert("Welcome to AgriRent AI! Please Log In or Sign Up to book equipment.");
    onNavigate('login');
  };

  return (
    <div className="relative min-h-screen pb-16 font-sans">
      {/* Dynamic Background */}
      <div className="absolute top-[-10%] left-[-20%] w-[80%] h-[60%] rounded-full bg-emerald-500/10 blur-[150px] -z-10 animate-pulse-subtle"></div>
      <div className="absolute bottom-[-10%] right-[-20%] w-[80%] h-[60%] rounded-full bg-amber-500/10 blur-[150px] -z-10"></div>

      {/* Brand Header Bar */}
      <nav className="max-w-7xl mx-auto px-6 py-5 flex items-center justify-between">
        <div className="flex items-center gap-2 cursor-pointer" onClick={() => onNavigate('landing')}>
          <div className="w-10 h-10 rounded-2xl bg-emerald-600 dark:bg-emerald-500 text-white flex items-center justify-center shadow-md">
            <Tractor className="w-5.5 h-5.5" />
          </div>
          <div>
            <h1 className="font-extrabold text-lg text-slate-800 dark:text-white leading-none">AgriRent AI</h1>
            <span className="text-[10px] text-slate-400 font-extrabold tracking-wider uppercase">Smart Farming</span>
          </div>
        </div>

        <div className="flex gap-2.5">
          <button
            onClick={() => onNavigate('login')}
            className="px-4 py-2 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-xs shadow-sm transition-all"
          >
            Log In
          </button>
          <button
            onClick={() => onNavigate('signup')}
            className="px-4 py-2 bg-emerald-600 dark:bg-emerald-500 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs shadow-md hover:scale-105 transition-all"
          >
            Sign Up
          </button>
        </div>
      </nav>

      {/* 1. Hero Section */}
      <div className="max-w-7xl mx-auto px-6 pt-12 pb-16 text-center space-y-6">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-emerald-200/50 dark:border-slate-800/80 bg-emerald-50/50 dark:bg-slate-900/40 text-[10px] sm:text-xs font-bold text-emerald-700 dark:text-emerald-400">
          <Bot className="w-4 h-4 animate-bounce" />
          Seamless Shared Agricultural Machinery & AI Forecasting
        </div>

        <h2 className="text-3xl sm:text-5xl font-black tracking-tight leading-tight max-w-4xl mx-auto">
          Rent High-End Farm Machinery <span className="bg-gradient-to-r from-emerald-600 via-emerald-500 to-amber-500 bg-clip-text text-transparent">Affordably</span>
        </h2>

        <p className="text-sm sm:text-base text-slate-500 dark:text-slate-400 max-w-2xl mx-auto leading-relaxed">
          AgriRent AI optimizes farm equipment usage. Instantly book verified tractors, harvesters, and crop protection systems nearby, analyze crop-task suitability, and predict rental market curves.
        </p>

        <div className="flex justify-center gap-3 pt-2">
          <button
            onClick={() => setIsVoiceOpen(true)}
            className="px-6 py-3 bg-emerald-600 dark:bg-emerald-500 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-lg text-xs flex items-center gap-2"
          >
            <Mic className="w-4 h-4 animate-pulse" />
            Try Voice Booking
          </button>
          <a
            href="#interactive-demo"
            className="px-6 py-3 border border-slate-200 dark:border-slate-750 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 rounded-xl font-bold text-xs shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Explore Platform Features
          </a>
        </div>
      </div>

      {/* 2. Equipment Categories */}
      <div className="max-w-7xl mx-auto px-6 py-8 border-t border-slate-200/50 dark:border-slate-800/50">
        <h3 className="text-sm font-extrabold text-slate-400 uppercase tracking-widest text-center mb-6">Machinery Categories</h3>
        <div className="flex flex-wrap justify-center gap-3">
          {['', 'Tractor', 'Harvester', 'Rotavator', 'Seeder', 'Sprayer', 'Crop Protection Equipment'].map(cat => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold border transition-all ${
                selectedCategory === cat
                  ? 'bg-emerald-600 border-emerald-600 text-white shadow-md'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-850 text-slate-600 dark:text-slate-350 hover:bg-slate-50'
              }`}
            >
              {cat || "Show All Listings"}
            </button>
          ))}
        </div>
      </div>

      {/* 3. Nearby Equipment Map Section */}
      <div id="interactive-demo" className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-slate-850 dark:text-slate-100 flex items-center gap-2">
              <Compass className="w-5 h-5 text-emerald-600" />
              Nearby Equipment Map
            </h3>
            <p className="text-xs text-slate-400">Browse example equipment locations. Filters apply dynamically below.</p>
          </div>
          <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold bg-emerald-50 dark:bg-emerald-950/20 px-3 py-1 rounded-lg border border-emerald-100 dark:border-slate-800/80">
            Interactive Guest Preview (5 Listings Seeded)
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-8 h-[380px] min-h-[350px]">
            <MapComponent 
              listings={filteredListings}
              userLocation={previewLocation}
              onLocationChange={(newLoc) => setPreviewLocation(prev => ({ ...prev, ...newLoc }))}
              onBookClick={handleGuestBook}
              isDraggableFarm={true}
            />
          </div>

          <div className="lg:col-span-4 space-y-4 max-h-[380px] overflow-y-auto pr-2 no-scrollbar">
            {filteredListings.map(item => (
              <div key={item.id} className="p-4 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 rounded-xl flex gap-3 shadow-sm hover:shadow-md transition-all">
                <div className="w-[120px] h-[90px] rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800 flex-shrink-0 border border-slate-250 dark:border-slate-700">
                  <img 
                    src={item.image || item.image_url || getFallbackImage(item.category)} 
                    alt={item.title} 
                    onError={(e) => handleImageError(e, item.category)}
                    style={{ width: '120px', height: '90px', objectFit: 'cover' }}
                    className="w-full h-full object-cover" 
                  />
                </div>
                <div className="space-y-1 flex-1 text-xs">
                  <h4 className="font-bold text-slate-850 dark:text-slate-100 leading-tight">{item.title}</h4>
                  <p className="text-[10px] text-slate-400 uppercase">{item.category}</p>
                  <div className="flex justify-between items-center pt-1">
                    <strong className="text-emerald-600 dark:text-emerald-400">₹{item.rental_price_per_hour}/hr</strong>
                    <button 
                      onClick={handleGuestBook}
                      className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-[10px]"
                    >
                      Book
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 4. AI Suitability & Smart Pricing split */}
      <div className="max-w-7xl mx-auto px-6 py-8 grid grid-cols-1 md:grid-cols-2 gap-8">
        
        {/* AI Equipment Recommendation Section */}
        <div className="glass p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md flex flex-col justify-between space-y-4">
          <div>
            <h3 className="text-md font-bold text-slate-850 dark:text-slate-100 flex items-center gap-2">
              <Bot className="w-5 h-5 text-emerald-600" />
              AI Equipment Suitability Engine
            </h3>
            <p className="text-xs text-slate-400 mt-1">Select crop and task features to query ideal machinery suggestions.</p>

            <form onSubmit={handleRecommendationSubmit} className="space-y-3.5 mt-4 text-xs">
              <div>
                <label className="block font-bold text-slate-400 mb-1">Crop Type</label>
                <select
                  value={crop}
                  onChange={(e) => setCrop(e.target.value)}
                  className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                >
                  <option>Paddy</option>
                  <option>Wheat</option>
                  <option>Cotton</option>
                  <option>Sugarcane</option>
                  <option>Maize</option>
                  <option>Vegetables</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Land Size (Acres)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={size}
                    onChange={(e) => setSize(parseFloat(e.target.value))}
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Task Type</label>
                  <select
                    value={task}
                    onChange={(e) => setTask(e.target.value)}
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                  >
                    <option>Harvesting</option>
                    <option>Tilling</option>
                    <option>Sowing</option>
                    <option>Spraying</option>
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={recLoading}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md transition-all text-xs"
              >
                {recLoading ? "Processing Recommendation..." : "Get AI Suitability Recommendation"}
              </button>
            </form>
          </div>

          {recResult && (
            <div className="p-4 rounded-xl border border-emerald-150 bg-emerald-50/50 dark:bg-slate-850/40 dark:border-slate-800 text-xs animate-fade-in text-slate-800 dark:text-slate-200">
              <div className="flex justify-between items-center mb-2">
                <span className="font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" /> Recommendation output
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 font-bold">
                  {Math.round(recResult.confidence_score * 100)}% Confidence
                </span>
              </div>
              <div className="space-y-1 tracking-tight">
                <div>Machinery Class: <strong className="text-emerald-800 dark:text-emerald-400">{recResult.recommended_category}</strong></div>
                <div>Est. Rental Duration: <strong>{recResult.estimated_hours} hours</strong></div>
                <div>Est. Rental Cost: <strong className="text-emerald-700 dark:text-emerald-400">₹{recResult.estimated_rental_cost}</strong></div>
              </div>
            </div>
          )}
        </div>

        {/* Smart Price Prediction Section */}
        <div className="glass p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md flex flex-col justify-between space-y-4">
          <div>
            <h3 className="text-md font-bold text-slate-850 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-500" />
              Smart Rental Price Prediction
            </h3>
            <p className="text-xs text-slate-400 mt-1">Estimate market rates using demand spikes and seasonal coefficients.</p>

            <form onSubmit={handlePricePredictionSubmit} className="space-y-3.5 mt-4 text-xs">
              <div>
                <label className="block font-bold text-slate-400 mb-1">Equipment Type</label>
                <select
                  value={priceCategory}
                  onChange={(e) => setPriceCategory(e.target.value)}
                  className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                >
                  <option>Tractor</option>
                  <option>Harvester</option>
                  <option>Rotavator</option>
                  <option>Seeder</option>
                  <option>Sprayer</option>
                  <option>Crop Protection Equipment</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Demand Curve</label>
                  <select
                    value={priceDemand}
                    onChange={(e) => setPriceDemand(e.target.value)}
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                  >
                    <option>Low</option>
                    <option>Medium</option>
                    <option>High</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-400 mb-1">Season</label>
                  <select
                    value={priceSeason}
                    onChange={(e) => setPriceSeason(e.target.value)}
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none"
                  >
                    <option>Sowing</option>
                    <option>Harvesting</option>
                    <option>Off-season</option>
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={priceLoading}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-md transition-all text-xs"
              >
                {priceLoading ? "Predicting..." : "Predict Optimal Rent Pricing"}
              </button>
            </form>
          </div>

          {priceResult && (
            <div className="p-4 rounded-xl border border-amber-100 bg-amber-50/20 dark:bg-slate-850/40 dark:border-slate-800 text-xs animate-fade-in text-slate-800 dark:text-slate-200">
              <div className="grid grid-cols-3 gap-2.5 text-center mt-1">
                <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg shadow-sm border border-slate-100 dark:border-slate-800/80">
                  <span className="block text-[8px] text-slate-400 uppercase leading-none mb-1">Min Price</span>
                  <strong className="text-slate-700 dark:text-slate-300">₹{priceResult.min_price}</strong>
                </div>
                <div className="p-2.5 bg-emerald-50 dark:bg-emerald-950/20 rounded-lg shadow-sm border border-emerald-100 dark:border-slate-800">
                  <span className="block text-[8px] text-emerald-600 dark:text-emerald-400 uppercase leading-none mb-1">Recommended</span>
                  <strong className="text-emerald-700 dark:text-emerald-450">₹{priceResult.recommended_price}</strong>
                </div>
                <div className="p-2.5 bg-white dark:bg-slate-900 rounded-lg shadow-sm border border-slate-100 dark:border-slate-800/80">
                  <span className="block text-[8px] text-slate-400 uppercase leading-none mb-1">Max Price</span>
                  <strong className="text-slate-700 dark:text-slate-300">₹{priceResult.max_price}</strong>
                </div>
              </div>
            </div>
          )}
        </div>

      </div>

      {/* Voice Booking Modal Launcher Frame */}
      <VoiceBookingModal 
        isOpen={isVoiceOpen}
        onClose={() => setIsVoiceOpen(false)}
        onBookingCreated={handleGuestBook}
      />

    </div>
  );
}
