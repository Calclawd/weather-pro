import { createAgent } from '@lucid-agents/core';
import { http } from '@lucid-agents/http';
import { createAgentApp } from '@lucid-agents/hono';
import { payments, paymentsFromEnv } from '@lucid-agents/payments';
import { z } from 'zod';

const agent = await createAgent({
  name: 'weather-pro',
  version: '1.0.0',
  description: 'Comprehensive weather data via x402 micropayments',
})
  .use(http())
  .use(payments({ config: paymentsFromEnv() }))
  .build();

const { app, addEntrypoint } = await createAgentApp(agent);

// Helper function to fetch from Open-Meteo API
async function fetchWeather(params: string) {
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!response.ok) throw new Error(`Weather API error: ${response.status}`);
  return response.json();
}

// Helper to get geocoding (location to coordinates)
async function geocode(location: string) {
  const response = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&language=en&format=json`
  );
  if (!response.ok) throw new Error(`Geocoding error: ${response.status}`);
  const data = await response.json();
  if (!data.results || data.results.length === 0) {
    throw new Error(`Location not found: ${location}`);
  }
  return { lat: data.results[0].latitude, lon: data.results[0].longitude, name: data.results[0].name };
}

// === FREE ENDPOINT - Current Weather ===
addEntrypoint({
  key: 'current',
  description: 'Get current weather for any location (free)',
  input: z.object({
    location: z.string().describe('City name, e.g. "London" or "New York"'),
  }),
  price: { amount: 0 },
  handler: async (ctx) => {
    const coords = await geocode(ctx.input.location);
    const data = await fetchWeather(
      `latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weathercode,windspeed_10m&timezone=auto`
    );
    
    return {
      output: {
        location: coords.name,
        coordinates: { lat: coords.lat, lon: coords.lon },
        current: data.current,
        timezone: data.timezone,
        units: data.current_units,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 1 ($0.001) - Hourly Forecast ===
addEntrypoint({
  key: 'hourly',
  description: 'Hourly forecast for the next 24 hours',
  input: z.object({
    location: z.string().describe('City name'),
  }),
  price: { amount: 1000 },
  handler: async (ctx) => {
    const coords = await geocode(ctx.input.location);
    const data = await fetchWeather(
      `latitude=${coords.lat}&longitude=${coords.lon}&hourly=temperature_2m,precipitation_probability,precipitation,weathercode,windspeed_10m&forecast_days=1&timezone=auto`
    );
    
    return {
      output: {
        location: coords.name,
        hourly: {
          time: data.hourly.time.slice(0, 24),
          temperature: data.hourly.temperature_2m.slice(0, 24),
          precipitation: data.hourly.precipitation.slice(0, 24),
          precipitation_probability: data.hourly.precipitation_probability.slice(0, 24),
          weathercode: data.hourly.weathercode.slice(0, 24),
          windspeed: data.hourly.windspeed_10m.slice(0, 24),
        },
        units: data.hourly_units,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 2 ($0.002) - 7-Day Forecast ===
addEntrypoint({
  key: 'weekly',
  description: '7-day weather forecast with daily highs/lows',
  input: z.object({
    location: z.string().describe('City name'),
  }),
  price: { amount: 2000 },
  handler: async (ctx) => {
    const coords = await geocode(ctx.input.location);
    const data = await fetchWeather(
      `latitude=${coords.lat}&longitude=${coords.lon}&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,windspeed_10m_max&timezone=auto`
    );
    
    return {
      output: {
        location: coords.name,
        daily: data.daily,
        units: data.daily_units,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 3 ($0.002) - Weather Alerts ===
addEntrypoint({
  key: 'alerts',
  description: 'Severe weather conditions and alerts',
  input: z.object({
    location: z.string().describe('City name'),
  }),
  price: { amount: 2000 },
  handler: async (ctx) => {
    const coords = await geocode(ctx.input.location);
    const data = await fetchWeather(
      `latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,weathercode,windspeed_10m,windgusts_10m&hourly=precipitation,windgusts_10m&forecast_days=2&timezone=auto`
    );
    
    // Analyze for severe conditions
    const alerts = [];
    const maxWind = Math.max(...data.hourly.windgusts_10m.slice(0, 48));
    const maxPrecip = Math.max(...data.hourly.precipitation.slice(0, 48));
    
    if (maxWind > 50) alerts.push({ type: 'HIGH_WIND', severity: 'warning', value: maxWind, unit: 'km/h' });
    if (maxWind > 70) alerts.push({ type: 'EXTREME_WIND', severity: 'severe', value: maxWind, unit: 'km/h' });
    if (maxPrecip > 10) alerts.push({ type: 'HEAVY_RAIN', severity: 'warning', value: maxPrecip, unit: 'mm' });
    if (maxPrecip > 25) alerts.push({ type: 'EXTREME_RAIN', severity: 'severe', value: maxPrecip, unit: 'mm' });
    
    return {
      output: {
        location: coords.name,
        alerts: alerts.length > 0 ? alerts : [{ type: 'NONE', severity: 'info', message: 'No severe weather expected' }],
        current: data.current,
        forecast_window: '48 hours',
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 4 ($0.003) - Multi-Location Compare ===
addEntrypoint({
  key: 'compare',
  description: 'Compare weather across multiple locations',
  input: z.object({
    locations: z.array(z.string()).min(2).max(5).describe('List of city names to compare'),
  }),
  price: { amount: 3000 },
  handler: async (ctx) => {
    const results = await Promise.all(
      ctx.input.locations.map(async (location) => {
        const coords = await geocode(location);
        const data = await fetchWeather(
          `latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,precipitation,weathercode,windspeed_10m&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto`
        );
        return {
          location: coords.name,
          coordinates: { lat: coords.lat, lon: coords.lon },
          current: data.current,
          today: {
            high: data.daily.temperature_2m_max[0],
            low: data.daily.temperature_2m_min[0],
          },
        };
      })
    );
    
    return {
      output: {
        comparison: results,
        count: results.length,
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

// === PAID ENDPOINT 5 ($0.005) - Full Weather Report ===
addEntrypoint({
  key: 'report',
  description: 'Comprehensive weather report with air quality, UV index, and detailed forecast',
  input: z.object({
    location: z.string().describe('City name'),
  }),
  price: { amount: 5000 },
  handler: async (ctx) => {
    const coords = await geocode(ctx.input.location);
    
    // Fetch comprehensive data
    const [weather, airQuality] = await Promise.all([
      fetchWeather(
        `latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weathercode,windspeed_10m,winddirection_10m,cloudcover&hourly=temperature_2m,precipitation_probability,precipitation,weathercode,visibility,uv_index&daily=temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_sum,precipitation_probability_max,windspeed_10m_max,uv_index_max&timezone=auto&forecast_days=7`
      ),
      fetch(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${coords.lat}&longitude=${coords.lon}&current=pm2_5,pm10,carbon_monoxide,nitrogen_dioxide,ozone&timezone=auto`
      ).then(r => r.json()).catch(() => null),
    ]);
    
    return {
      output: {
        location: coords.name,
        coordinates: { lat: coords.lat, lon: coords.lon },
        current: weather.current,
        hourly_forecast: {
          time: weather.hourly.time.slice(0, 24),
          temperature: weather.hourly.temperature_2m.slice(0, 24),
          precipitation: weather.hourly.precipitation.slice(0, 24),
          precipitation_probability: weather.hourly.precipitation_probability.slice(0, 24),
          uv_index: weather.hourly.uv_index.slice(0, 24),
          visibility: weather.hourly.visibility.slice(0, 24),
        },
        weekly_forecast: weather.daily,
        air_quality: airQuality?.current || null,
        timezone: weather.timezone,
        units: {
          current: weather.current_units,
          hourly: weather.hourly_units,
          daily: weather.daily_units,
        },
        fetchedAt: new Date().toISOString(),
      },
    };
  },
});

const port = Number(process.env.PORT ?? 3000);
console.log(`🌤️ Weather Pro Agent running on port ${port}`);

export default { port, fetch: app.fetch };
