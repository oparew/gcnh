// GCHN Technical Analytical Dashboard (v4)
// Adds:
// - Region choropleth (count or NGO density per 100k) using ghana_admin.geojson
// - Population-based density using districts POPU_2023 aggregated to region
// - Export filtered NGOs to CSV

const state = {
  pointsFC: null,
  districtsFC: null,
  regionsFC: null,

  points: [],
  districts: [],
  regions: [],

  filteredPoints: [],
  selectedDistrictId: null,
  selectedDistrictName: null,

  pointDistrictId: new Map(),        // pointIndex -> districtId
  districtCountsFiltered: new Map(), // districtId -> count

  districtById: new Map(),           // districtId -> feature

  regionPop: new Map(),              // regionNorm -> pop (sum POPU_2023 from districts)
  regionByNorm: new Map(),           // regionNorm -> region feature (admin)
  regionCountsFiltered: new Map(),   // regionNorm -> NGOs count (filtered)
  regionDensityFiltered: new Map(),  // regionNorm -> density per 100k

  charts: { regions: null, themes: null }
};

function $(id){ return document.getElementById(id); }

function normName(s){
  if (s === null || s === undefined) return "";
  return String(s).trim().toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/[^A-Z0-9 ]/g, "");
}

function uniq(arr){
  return Array.from(new Set(arr.filter(v => v !== null && v !== undefined && String(v).trim() !== "")))
    .sort((a,b)=> String(a).localeCompare(String(b)));
}

function toNum(v){
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtInt(n){
  if (n === null || n === undefined) return "—";
  return new Intl.NumberFormat().format(n);
}

function fmtNum(n, dp=1){
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toFixed(dp);
}

function median(nums){
  const a = nums.filter(n => Number.isFinite(n)).sort((x,y)=>x-y);
  if (!a.length) return null;
  const mid = Math.floor(a.length/2);
  return a.length % 2 ? a[mid] : (a[mid-1] + a[mid]) / 2;
}

function getSelectedValues(sel){
  return Array.from(sel.selectedOptions).map(o => o.value);
}

function buildSelectOptions(sel, values){
  sel.innerHTML = "";
  values.forEach(v => {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    sel.appendChild(opt);
  });
}

function popupHtml(p){
  const safe = (v) => (v === null || v === undefined || String(v).trim()==="") ? "—" : String(v);
  const email = safe(p.email);
  const phone = safe(p.phone_contact);
  const emailHtml = email !== "—" ? `<a href="mailto:${email}">${email}</a>` : "—";
  const phoneHtml = phone !== "—" ? `<a href="tel:${phone}">${phone}</a>` : "—";

  return `
    <div style="font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial;">
      <div style="font-weight:900;margin-bottom:8px">${safe(p.org_name)}${safe(p.acronym)!=="—" ? ` <span style="font-weight:800;color:#2563eb">(${safe(p.acronym)})</span>` : ""}</div>
      <div style="display:grid;gap:6px">
        <div><strong>Region:</strong> ${safe(p.region)}</div>
        <div><strong>District reach:</strong> ${safe(p.district_count)}</div>
        <div><strong>Ops level:</strong> ${safe(p.ops_level)}</div>
        <div><strong>Focus theme:</strong> ${safe(p.focus_theme)}</div>
        <div><strong>Thematics:</strong> ${safe(p.thematics)}</div>
        <div><strong>Email:</strong> ${emailHtml}</div>
        <div><strong>Phone:</strong> ${phoneHtml}</div>
      </div>
      <div style="margin-top:8px;color:rgba(20,30,50,.75);font-size:11px">${safe(p.office_location)}</div>
    </div>
  `;
}

function districtColor(count){
  const d = Number(count) || 0;
  return d >= 21 ? "#d7301f" :
         d >= 11 ? "#ef6548" :
         d >=  6 ? "#fc8d59" :
         d >=  3 ? "#fdbb84" :
         d >=  1 ? "#fdd49e" :
                   "#fff7ec";
}

function regionColorByCount(count){
  const d = Number(count) || 0;
  return d >= 40 ? "#4c1d95" :
         d >= 25 ? "#6d28d9" :
         d >= 15 ? "#7c3aed" :
         d >=  8 ? "#8b5cf6" :
         d >=  3 ? "#a78bfa" :
         d >=  1 ? "#ddd6fe" :
                   "#f5f3ff";
}

function regionColorByDensity(dens){
  const d = Number(dens) || 0;
  return d >= 1.5 ? "#064e3b" :
         d >= 1.0 ? "#047857" :
         d >= 0.7 ? "#059669" :
         d >= 0.4 ? "#10b981" :
         d >= 0.2 ? "#34d399" :
         d >= 0.1 ? "#6ee7b7" :
                    "#ecfdf5";
}

let map, pointsCluster, pointsLayer;
let districtsLayer, districtsOutlineLayer, selectionLayer;
let regionsLayer, regionsOutlineLayer;

function initMap(){
  map = L.map("map", { zoomControl: true });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);
  map.setView([7.95, -1.03], 7);

  pointsCluster = L.markerClusterGroup({ showCoverageOnHover:false, maxClusterRadius:45 });
  pointsLayer = pointsCluster;
}

function updateSelectionChip(){
  if (state.selectedDistrictName){
    $("chipSelection").textContent = `Selected district: ${state.selectedDistrictName}`;
    $("chipSelection").style.borderColor = "rgba(94,234,212,.55)";
  } else {
    $("chipSelection").textContent = "No district selected";
    $("chipSelection").style.borderColor = "rgba(255,255,255,.16)";
  }
}

function toggleDistrictSelection(feature, layer){
  const id = String(feature.properties?.ID ?? feature.properties?.fid);
  const name = feature.properties?.DISTRICT ?? feature.properties?.NAME ?? "District";

  if (state.selectedDistrictId === id){
    state.selectedDistrictId = null;
    state.selectedDistrictName = null;
    selectionLayer.clearLayers();
  } else {
    state.selectedDistrictId = id;
    state.selectedDistrictName = name;
    selectionLayer.clearLayers();
    selectionLayer.addData(feature);
    map.fitBounds(layer.getBounds().pad(0.12));
  }

  updateSelectionChip();
  applyFilters();
}

function computePointDistrictMapping(){
  const districts = state.districts;
  const points = state.points;

  const turfDistricts = districts.map(d => turf.feature(d.geometry, d.properties));
  const turfPoints = points.map(p => turf.point(p.geometry.coordinates, p.properties));

  state.pointDistrictId.clear();

  for (let i=0;i<turfPoints.length;i++){
    const pt = turfPoints[i];
    let foundId = null;

    for (let j=0;j<turfDistricts.length;j++){
      const poly = turfDistricts[j];
      if (turf.booleanPointInPolygon(pt, poly)){
        foundId = districts[j].properties?.ID ?? districts[j].properties?.fid ?? j;
        break;
      }
    }
    if (foundId !== null){
      state.pointDistrictId.set(i, String(foundId));
    }
  }
}

function computeRegionPopulationFromDistricts(){
  state.regionPop.clear();
  state.districts.forEach(d => {
    const reg = normName(d.properties?.REGION ?? d.properties?.NEW_REGION);
    const pop = toNum(d.properties?.POPU_2023);
    if (!reg || pop === null) return;
    state.regionPop.set(reg, (state.regionPop.get(reg) || 0) + pop);
  });
}

function indexRegionsByName(){
  state.regionByNorm.clear();
  state.regions.forEach(r => {
    const name = normName(r.properties?.ADM1_EN);
    if (name) state.regionByNorm.set(name, r);
  });
}

function computeDistrictCountsFiltered(filteredPoints){
  state.districtCountsFiltered.clear();
  filteredPoints.forEach(f => {
    const did = state.pointDistrictId.get(f.__idx);
    if (!did) return;
    state.districtCountsFiltered.set(did, (state.districtCountsFiltered.get(did) || 0) + 1);
  });
}

function computeRegionStatsFiltered(filteredPoints){
  state.regionCountsFiltered.clear();
  state.regionDensityFiltered.clear();

  // counts from points
  filteredPoints.forEach(f => {
    const reg = normName(f.properties?.region);
    if (!reg) return;
    state.regionCountsFiltered.set(reg, (state.regionCountsFiltered.get(reg) || 0) + 1);
  });

  // density using regionPop
  for (const [reg, c] of state.regionCountsFiltered.entries()){
    const pop = state.regionPop.get(reg);
    if (!pop || pop <= 0) continue;
    const dens = (c / pop) * 100000.0;
    state.regionDensityFiltered.set(reg, dens);
  }
}

function buildDistrictLayers(){
  const geojson = {
    type:"FeatureCollection",
    features: state.districts.map((d, j) => {
      const id = String(d.properties?.ID ?? d.properties?.fid ?? j);
      const count = state.districtCountsFiltered.get(id) || 0;
      const props = Object.assign({}, d.properties, { ngo_count_filtered: count });
      return { type:"Feature", geometry: d.geometry, properties: props };
    })
  };

  if (districtsLayer) districtsLayer.remove();

  districtsLayer = L.geoJSON(geojson, {
    style: (feature) => ({
      fillColor: districtColor(feature.properties.ngo_count_filtered),
      fillOpacity: 0.70,
      color: "rgba(30, 41, 59, .7)",
      weight: 1
    }),
    onEachFeature: (feature, layer) => {
      const name = feature.properties?.DISTRICT ?? feature.properties?.NAME ?? "District";
      const region = feature.properties?.REGION ?? feature.properties?.NEW_REGION ?? "—";
      const c = feature.properties?.ngo_count_filtered ?? 0;
      layer.bindPopup(`<b>${name}</b><br/>Region: ${region}<br/>NGOs (filtered): ${c}`);
      layer.on("click", () => toggleDistrictSelection(feature, layer));
    }
  });

  if (!districtsOutlineLayer){
    districtsOutlineLayer = L.geoJSON(state.districtsFC, {
      style: () => ({ fillOpacity: 0, color: "rgba(255,255,255,.18)", weight: 1 })
    });
  }

  if (!selectionLayer){
    selectionLayer = L.geoJSON({type:"FeatureCollection",features:[]}, {
      style: () => ({ fillOpacity: 0.0, color: "rgba(94,234,212,1)", weight: 3 })
    });
  }
}

function buildRegionLayers(){
  const metric = $("selMetric").value; // "count" or "density"

  const fc = {
    type:"FeatureCollection",
    features: state.regions.map(r => {
      const reg = normName(r.properties?.ADM1_EN);
      const c = state.regionCountsFiltered.get(reg) || 0;
      const pop = state.regionPop.get(reg) || null;
      const dens = state.regionDensityFiltered.get(reg) || 0;
      const props = Object.assign({}, r.properties, {
        ngo_count_filtered: c,
        popu_2023: pop,
        ngo_per_100k: dens
      });
      return { type:"Feature", geometry: r.geometry, properties: props };
    })
  };

  if (regionsLayer) regionsLayer.remove();

  regionsLayer = L.geoJSON(fc, {
    style: (feature) => {
      const c = feature.properties.ngo_count_filtered || 0;
      const dens = feature.properties.ngo_per_100k || 0;
      const fill = metric === "density" ? regionColorByDensity(dens) : regionColorByCount(c);
      return { fillColor: fill, fillOpacity: 0.25, color: "rgba(255,255,255,.25)", weight: 2 };
    },
    onEachFeature: (feature, layer) => {
      const name = feature.properties?.ADM1_EN ?? "Region";
      const c = feature.properties?.ngo_count_filtered ?? 0;
      const pop = feature.properties?.popu_2023;
      const dens = feature.properties?.ngo_per_100k;
      layer.bindPopup(`<b>${name}</b><br/>NGOs (filtered): ${c}<br/>Pop (2023): ${pop ? fmtInt(Math.round(pop)) : "—"}<br/>Per 100k: ${dens ? fmtNum(dens,2) : "—"}`);
    }
  });

  if (!regionsOutlineLayer){
    regionsOutlineLayer = L.geoJSON(state.regionsFC, {
      style: () => ({ fillOpacity: 0, color: "rgba(255,255,255,.30)", weight: 2 })
    });
  }
}

function renderPoints(features){
  pointsCluster.clearLayers();

  features.forEach((f) => {
    const coords = f.geometry.coordinates;
    const p = f.properties || {};
    const reach = toNum(p.district_count) ?? 0;
    const radius = reach >= 11 ? 12 : reach >= 6 ? 10 : reach >= 3 ? 8 : 6;

    const marker = L.circleMarker([coords[1], coords[0]], {
      radius,
      color: "rgba(255,255,255,.35)",
      weight: 1,
      fillColor: "rgba(96,165,250,.85)",
      fillOpacity: 0.9
    });

    marker.bindPopup(popupHtml(p), { maxWidth: 360 });
    marker.__feature = f;
    pointsCluster.addLayer(marker);
  });
}

function passesFilters(f){
  const p = f.properties || {};

  const q = $("qSearch").value.trim().toUpperCase();
  if (q){
    const hay = `${p.org_name ?? ""} ${p.acronym ?? ""}`.toUpperCase();
    if (!hay.includes(q)) return false;
  }

  const minReach = Number($("rngReach").value) || 0;
  const dc = toNum(p.district_count) ?? 0;
  if (dc < minReach) return false;

  const rSel = getSelectedValues($("selRegion"));
  if (rSel.length && !rSel.includes(String(p.region ?? ""))) return false;

  const oSel = getSelectedValues($("selOps"));
  if (oSel.length && !oSel.includes(String(p.ops_level ?? ""))) return false;

  const tSel = getSelectedValues($("selTheme"));
  if (tSel.length && !tSel.includes(String(p.focus_theme ?? ""))) return false;

  const thSel = getSelectedValues($("selThematics"));
  if (thSel.length && !thSel.includes(String(p.thematics ?? ""))) return false;

  if (state.selectedDistrictId){
    const did = state.pointDistrictId.get(f.__idx);
    if (!did || did !== state.selectedDistrictId) return false;
  }

  return true;
}

function topNCounts(items, n=10){
  const m = new Map();
  items.forEach(v => {
    const key = (v === null || v === undefined || String(v).trim()==="") ? "—" : String(v);
    m.set(key, (m.get(key) || 0) + 1);
  });
  const sorted = Array.from(m.entries()).sort((a,b)=>b[1]-a[1]).slice(0,n);
  return { labels: sorted.map(x=>x[0]), values: sorted.map(x=>x[1]) };
}

function renderCharts(filteredPoints){
  const reg = topNCounts(filteredPoints.map(f => f.properties?.region), 10);
  const thm = topNCounts(filteredPoints.map(f => f.properties?.focus_theme), 10);

  const commonOpts = {
    responsive:true,
    maintainAspectRatio:false,
    plugins:{ legend:{ display:false } },
    scales:{
      x:{ ticks:{ color:"rgba(231,238,252,.85)" }, grid:{ color:"rgba(255,255,255,.08)" } },
      y:{ ticks:{ color:"rgba(231,238,252,.85)" }, grid:{ color:"rgba(255,255,255,.08)" }, beginAtZero:true }
    }
  };

  if (state.charts.regions) state.charts.regions.destroy();
  if (state.charts.themes) state.charts.themes.destroy();

  state.charts.regions = new Chart($("chartRegions"), {
    type:"bar",
    data:{ labels: reg.labels, datasets:[{ data: reg.values }] },
    options: commonOpts
  });

  state.charts.themes = new Chart($("chartThemes"), {
    type:"bar",
    data:{ labels: thm.labels, datasets:[{ data: thm.values }] },
    options: commonOpts
  });
}

function computeKpis(filteredPoints){
  const total = filteredPoints.length;

  const regions = uniq(filteredPoints.map(f => f.properties?.region));
  const districtsWith = Array.from(state.districtCountsFiltered.values()).filter(v => v > 0).length;

  // Density KPI: median region NGO per 100k (only regions with pop)
  const densVals = Array.from(state.regionDensityFiltered.values()).filter(v => Number.isFinite(v));
  const densMed = median(densVals);

  $("kpiTotal").textContent = fmtInt(total);
  $("kpiRegions").textContent = fmtInt(regions.length);
  $("kpiDistricts").textContent = fmtInt(districtsWith);
  $("kpiDensity").textContent = densMed === null ? "—" : fmtNum(densMed, 2);
}

function renderTopDistrictsTable(){
  const tbody = $("tblTopDistricts").querySelector("tbody");
  tbody.innerHTML = "";

  const rows = state.districts.map((d, j) => {
    const id = String(d.properties?.ID ?? d.properties?.fid ?? j);
    const count = state.districtCountsFiltered.get(id) || 0;
    return {
      id,
      district: d.properties?.DISTRICT ?? d.properties?.NAME ?? "District",
      region: d.properties?.REGION ?? d.properties?.NEW_REGION ?? "—",
      count
    };
  }).sort((a,b)=>b.count-a.count).slice(0,20);

  rows.forEach(r => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${r.district}</td><td class="num">${r.count}</td><td>${r.region}</td>`;
    tr.addEventListener("click", () => {
      const f = state.districtById.get(r.id);
      if (!f) return;
      // select
      state.selectedDistrictId = r.id;
      state.selectedDistrictName = r.district;
      selectionLayer.clearLayers();
      selectionLayer.addData(f);
      updateSelectionChip();
      // zoom
      const layer = L.geoJSON(f);
      map.fitBounds(layer.getBounds().pad(0.12));
      applyFilters();
    });
    tbody.appendChild(tr);
  });
}

function renderTopRegionsTable(){
  const tbody = $("tblTopRegions").querySelector("tbody");
  tbody.innerHTML = "";

  // Build rows from admin regions
  const rows = state.regions.map(r => {
    const name = r.properties?.ADM1_EN ?? "Region";
    const reg = normName(name);
    const c = state.regionCountsFiltered.get(reg) || 0;
    const pop = state.regionPop.get(reg) || null;
    const dens = state.regionDensityFiltered.get(reg) || null;
    return { name, reg, c, pop, dens };
  }).sort((a,b)=> (b.dens||0) - (a.dens||0)).slice(0,16);

  rows.forEach(r => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${r.name}</td><td class="num">${r.c}</td><td class="num">${r.pop?fmtInt(Math.round(r.pop)):"—"}</td><td class="num">${r.dens?fmtNum(r.dens,2):"—"}</td>`;
    tr.addEventListener("click", () => {
      // zoom to region
      const f = state.regionByNorm.get(r.reg);
      if (!f) return;
      const layer = L.geoJSON(f);
      map.fitBounds(layer.getBounds().pad(0.12));
    });
    tbody.appendChild(tr);
  });
}

function renderNgoTable(filteredPoints){
  const tbody = $("tblNgOs").querySelector("tbody");
  tbody.innerHTML = "";

  const rows = [...filteredPoints].sort((a,b)=>{
    const da = toNum(a.properties?.district_count) ?? -Infinity;
    const db = toNum(b.properties?.district_count) ?? -Infinity;
    if (db !== da) return db - da;
    return String(a.properties?.org_name ?? "").localeCompare(String(b.properties?.org_name ?? ""));
  }).slice(0,400);

  rows.forEach(f => {
    const p = f.properties || {};
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td title="${String(p.org_name ?? "").replaceAll('"',"&quot;")}">${p.org_name ?? "—"}</td>
      <td>${p.region ?? "—"}</td>
      <td class="num">${p.district_count ?? "—"}</td>
      <td>${p.ops_level ?? "—"}</td>
    `;
    tr.addEventListener("click", () => {
      const c = f.geometry.coordinates;
      map.setView([c[1], c[0]], 11);
      pointsCluster.eachLayer(m => {
        try{
          const ll = m.getLatLng();
          if (Math.abs(ll.lat - c[1]) < 1e-7 && Math.abs(ll.lng - c[0]) < 1e-7){
            m.openPopup();
          }
        }catch(e){}
      });
    });
    tbody.appendChild(tr);
  });

  $("tblCount").textContent = fmtInt(rows.length);
}

function exportFilteredCsv(){
  const rows = state.filteredPoints.map(f => {
    const p = f.properties || {};
    const coords = f.geometry?.coordinates || [null,null];
    return Object.assign({}, p, { longitude: coords[0], latitude: coords[1] });
  });

  if (!rows.length){
    alert("No records to export with current filters.");
    return;
  }

  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    if (s.includes('"') || s.includes(",") || s.includes("\n")){
      return '"' + s.replaceAll('"','""') + '"';
    }
    return s;
  };

  const csv = [cols.join(",")]
    .concat(rows.map(r => cols.map(c => esc(r[c])).join(",")))
    .join("\n");

  const blob = new Blob([csv], { type:"text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  const ts = new Date().toISOString().slice(0,19).replaceAll(":","").replace("T","_");
  a.href = url;
  a.download = `gchn_filtered_${ts}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function applyFilters(){
  $("rngReachVal").textContent = $("rngReach").value;

  state.filteredPoints = state.points.filter(passesFilters);

  computeDistrictCountsFiltered(state.filteredPoints);
  computeRegionStatsFiltered(state.filteredPoints);

  computeKpis(state.filteredPoints);

  // rebuild choropleths
  buildDistrictLayers();
  buildRegionLayers();

  // if layers are on map, refresh by re-adding
  const hadDistricts = map.hasLayer(districtsLayer);
  const hadRegions = map.hasLayer(regionsLayer);
  if (hadDistricts){ map.removeLayer(districtsLayer); map.addLayer(districtsLayer); }
  if (hadRegions){ map.removeLayer(regionsLayer); map.addLayer(regionsLayer); }

  renderPoints(state.filteredPoints);
  renderCharts(state.filteredPoints);
  renderTopDistrictsTable();
  renderTopRegionsTable();
  renderNgoTable(state.filteredPoints);
}


function wireHelpModal(){
  const modal = document.getElementById("helpModal");
  const btnOpen = document.getElementById("btnHelp");
  const btnClose = document.getElementById("btnCloseHelp");
  const backdrop = document.getElementById("helpBackdrop");

  const open = () => { modal.setAttribute("aria-hidden","false"); };
  const close = () => { modal.setAttribute("aria-hidden","true"); };

  btnOpen?.addEventListener("click", open);
  btnClose?.addEventListener("click", close);
  backdrop?.addEventListener("click", close);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal.getAttribute("aria-hidden")==="false") close();
  });
}

function wireEvents(){
  ["qSearch","selRegion","selOps","selTheme","selThematics"].forEach(id => {
    $(id).addEventListener("input", applyFilters);
    $(id).addEventListener("change", applyFilters);
  });

  $("rngReach").addEventListener("input", applyFilters);

  $("selMetric").addEventListener("change", () => {
    buildRegionLayers();
    if (map.hasLayer(regionsLayer)){
      map.removeLayer(regionsLayer);
      map.addLayer(regionsLayer);
    }
  });

  $("btnExportCsv").addEventListener("click", exportFilteredCsv);

  $("btnReset").addEventListener("click", () => {
    $("qSearch").value = "";
    $("rngReach").value = "0";
    ["selRegion","selOps","selTheme","selThematics"].forEach(id => {
      Array.from($(id).options).forEach(o => o.selected = false);
    });
    state.selectedDistrictId = null;
    state.selectedDistrictName = null;
    selectionLayer.clearLayers();
    updateSelectionChip();
    map.setView([7.95, -1.03], 7);
    applyFilters();
  });
}


function extractLastUpdated(pointsFC){
  // Priority order:
  // 1) pointsFC.metadata.last_updated
  // 2) pointsFC.last_updated
  // 3) first feature properties.last_updated
  // 4) null
  try{
    if (pointsFC?.metadata?.last_updated) return String(pointsFC.metadata.last_updated);
    if (pointsFC?.last_updated) return String(pointsFC.last_updated);
    const f0 = (pointsFC?.features && pointsFC.features.length) ? pointsFC.features[0] : null;
    if (f0?.properties?.last_updated) return String(f0.properties.last_updated);
  }catch(e){}
  return null;
}

function extractDataVersion(pointsFC){
  try{
    if (pointsFC?.metadata?.data_version) return String(pointsFC.metadata.data_version);
    if (pointsFC?.data_version) return String(pointsFC.data_version);
    const f0 = (pointsFC?.features && pointsFC.features.length) ? pointsFC.features[0] : null;
    if (f0?.properties?.data_version) return String(f0.properties.data_version);
  }catch(e){}
  return null;
}

function setDataStamp(pointsFC){
  const el = document.getElementById("dataStamp");
  if (!el) return;
  const updated = extractLastUpdated(pointsFC);
  const ver = extractDataVersion(pointsFC);

  const shownUpdated = updated ? updated : "Unknown (not provided)";
  const shownVer = ver ? ver : "—";
  el.innerHTML = `<span>Data updated:</span> <span class="muted">${shownUpdated}</span> <span style="opacity:.6">•</span> <span>Version:</span> <span class="muted">${shownVer}</span>`;
}

async function loadData(){
  const [pointsFC, districtsFC, regionsFC] = await Promise.all([
    fetch("./data/points.geojson", { cache:"no-store" }).then(r => r.json()),
    fetch("./data/districts.geojson", { cache:"no-store" }).then(r => r.json()),
    fetch("./data/regions.geojson", { cache:"no-store" }).then(r => r.json())
  ]);

  state.pointsFC = pointsFC;
  setDataStamp(pointsFC);
  state.districtsFC = districtsFC;
  state.regionsFC = regionsFC;

  state.points = (pointsFC.features || []).filter(f => f.geometry?.type === "Point");
  state.districts = (districtsFC.features || []).filter(f => f.geometry && (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon"));
  state.regions = (regionsFC.features || []).filter(f => f.geometry && (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon"));

  state.points.forEach((f, idx) => f.__idx = idx);

  state.districtById.clear();
  state.districts.forEach((d, j) => {
    const id = String(d.properties?.ID ?? d.properties?.fid ?? j);
    state.districtById.set(id, d);
  });

  // index regions
  indexRegionsByName();

  // build filter vocab
  buildSelectOptions($("selRegion"), uniq(state.points.map(f => f.properties?.region)));
  buildSelectOptions($("selOps"), uniq(state.points.map(f => f.properties?.ops_level)));
  buildSelectOptions($("selTheme"), uniq(state.points.map(f => f.properties?.focus_theme)));
  buildSelectOptions($("selThematics"), uniq(state.points.map(f => f.properties?.thematics)));

  // spatial + population
  computePointDistrictMapping();
  computeRegionPopulationFromDistricts();

  // initial stats
  state.filteredPoints = [...state.points];
  computeDistrictCountsFiltered(state.filteredPoints);
  computeRegionStatsFiltered(state.filteredPoints);

  // build layers
  buildDistrictLayers();
  buildRegionLayers();

  if (!districtsOutlineLayer){
    districtsOutlineLayer = L.geoJSON(state.districtsFC, { style: () => ({ fillOpacity:0, color:"rgba(255,255,255,.16)", weight:1 })});
  }
  if (!selectionLayer){
    selectionLayer = L.geoJSON({type:"FeatureCollection",features:[]}, { style: () => ({ fillOpacity:0, color:"rgba(94,234,212,1)", weight:3 })});
  }
  if (!regionsOutlineLayer){
    regionsOutlineLayer = L.geoJSON(state.regionsFC, { style: () => ({ fillOpacity:0, color:"rgba(255,255,255,.28)", weight:2 })});
  }

  // Add layers
  pointsLayer.addTo(map);
  regionsLayer.addTo(map);
  districtsLayer.addTo(map);
  regionsOutlineLayer.addTo(map);
  districtsOutlineLayer.addTo(map);
  selectionLayer.addTo(map);

  // Layer control
  const overlays = {
    "NGO points (clustered)": pointsLayer,
    "Region choropleth (metric)": regionsLayer,
    "Region outlines": regionsOutlineLayer,
    "District choropleth (filtered NGO count)": districtsLayer,
    "District outlines": districtsOutlineLayer,
    "Selected district highlight": selectionLayer
  };
  L.control.layers({}, overlays, { collapsed:false, position:"topright" }).addTo(map);

  updateSelectionChip();

  // Fit to regions bounds
  try{
    const b = regionsLayer.getBounds();
    if (b.isValid()) map.fitBounds(b.pad(0.06));
  }catch(e){}

  applyFilters();
}

(async function main(){
  initMap();
  wireHelpModal();
  wireEvents();
  try{
    await loadData();
  } catch(e){
    console.error(e);
    alert("Failed to load GeoJSON. Run via a local server (python -m http.server), not by double-clicking index.html.");
  }
})();
