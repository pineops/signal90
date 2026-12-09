/*
 * A small stand-in for the Google Maps JavaScript API, served by tests/e2e/fake-nominatim.ts so the e2e suite never
 * calls Google. It draws a plain box with a "Google" mark, places overlays with a flat projection, zooms with the
 * wheel only when the app allows it (scrollwheel), reports clicks with their point, and answers Places suggestions
 * for the made-up addresses the suite uses. A key starting with "bad" is refused the way Google refuses a key: the
 * script loads, then window.gm_authFailure is called.
 */
(function () {
  const script = document.currentScript;
  const params = new URL(script.src).searchParams;
  const key = params.get("key") || "";
  window.__fakeGoogle = { key, libraries: params.get("libraries"), loads: (window.__fakeGoogle?.loads || 0) + 1 };

  class LatLng {
    constructor(lat, lng) {
      this._lat = Number(lat);
      this._lng = Number(lng);
    }
    lat() {
      return this._lat;
    }
    lng() {
      return this._lng;
    }
  }
  const plain = (p) => (p instanceof LatLng ? { lat: p.lat(), lng: p.lng() } : { lat: Number(p.lat), lng: Number(p.lng) });

  class LatLngBounds {
    constructor() {
      this.s = 90;
      this.n = -90;
      this.w = 180;
      this.e = -180;
    }
    extend(p) {
      const q = plain(p);
      this.s = Math.min(this.s, q.lat);
      this.n = Math.max(this.n, q.lat);
      this.w = Math.min(this.w, q.lng);
      this.e = Math.max(this.e, q.lng);
      return this;
    }
    contains(p) {
      const q = plain(p);
      return q.lat >= this.s && q.lat <= this.n && q.lng >= this.w && q.lng <= this.e;
    }
    center() {
      return { lat: (this.s + this.n) / 2, lng: (this.w + this.e) / 2 };
    }
  }

  class Events {
    constructor() {
      this._on = {};
    }
    addListener(name, fn) {
      (this._on[name] = this._on[name] || []).push(fn);
      return { remove: () => (this._on[name] = (this._on[name] || []).filter((f) => f !== fn)) };
    }
    _fire(name, arg) {
      for (const fn of this._on[name] || []) fn(arg || {});
    }
  }

  class Map extends Events {
    constructor(el, opts) {
      super();
      // How many maps this page has drawn, for tests that check a map is drawn again.
      window.__fakeGoogle.maps = (window.__fakeGoogle.maps || 0) + 1;
      this.el = el;
      this.opts = Object.assign({}, opts);
      this.center = plain(opts.center || { lat: 0, lng: 0 });
      this.zoom = opts.zoom || 4;
      this.overlays = [];
      el.style.position = "relative";
      el.style.overflow = "hidden";
      el.style.background = "#dfe7d8";
      el.setAttribute("data-fake-google", "map");
      this.pane = document.createElement("div");
      this.pane.style.cssText = "position:absolute;inset:0";
      el.append(this.pane);
      const mark = document.createElement("div");
      mark.className = "fake-google-credit";
      mark.textContent = "Google  Map data ©2026 Google";
      mark.style.cssText = "position:absolute;left:4px;bottom:2px;font:11px sans-serif;pointer-events:none";
      el.append(mark);
      this.setMapTypeId(opts.mapTypeId || "roadmap");
      el.addEventListener("click", (e) => {
        if (e.target !== el && e.target !== this.pane) return;
        const r = el.getBoundingClientRect();
        this._fire("click", { latLng: this.toLatLng(e.clientX - r.left, e.clientY - r.top) });
      });
      el.addEventListener("wheel", (e) => {
        if (this.opts.scrollwheel === false) return;
        e.preventDefault();
        this.setZoom(this.zoom + (e.deltaY < 0 ? 1 : -1));
      });
      setTimeout(() => this._fire("idle"));
    }
    scale() {
      return (256 * 2 ** this.zoom) / 360;
    }
    toPixel(p) {
      const q = plain(p);
      return { x: this.el.clientWidth / 2 + (q.lng - this.center.lng) * this.scale(), y: this.el.clientHeight / 2 - (q.lat - this.center.lat) * this.scale() };
    }
    toLatLng(x, y) {
      return new LatLng(this.center.lat - (y - this.el.clientHeight / 2) / this.scale(), this.center.lng + (x - this.el.clientWidth / 2) / this.scale());
    }
    redraw() {
      for (const o of this.overlays) o.draw();
    }
    setCenter(c) {
      this.center = plain(c);
      this.redraw();
    }
    getCenter() {
      return new LatLng(this.center.lat, this.center.lng);
    }
    setZoom(z) {
      this.zoom = Math.max(1, Math.min(21, z));
      this.redraw();
      this._fire("zoom_changed");
    }
    getZoom() {
      return this.zoom;
    }
    fitBounds(b) {
      this.center = b.center();
      this.zoom = 12;
      this.redraw();
      this._fire("zoom_changed");
    }
    getBounds() {
      const b = new LatLngBounds();
      b.extend(this.toLatLng(0, 0));
      b.extend(this.toLatLng(this.el.clientWidth, this.el.clientHeight));
      return b;
    }
    setMapTypeId(t) {
      this.mapTypeId = t;
      this.el.setAttribute("data-fake-map-type", t);
    }
    setOptions(o) {
      Object.assign(this.opts, o);
      if ("draggable" in o) this.el.setAttribute("data-fake-draggable", String(o.draggable));
    }
  }

  class OverlayView {
    static preventMapHitsAndGesturesFrom(el) {
      el.addEventListener("click", (e) => e.stopPropagation());
    }
    setMap(m) {
      if (this._map) {
        this._map.overlays = this._map.overlays.filter((o) => o !== this);
        this.onRemove();
      }
      this._map = m;
      if (m) {
        m.overlays.push(this);
        this.onAdd();
        this.draw();
      }
    }
    getMap() {
      return this._map;
    }
    getPanes() {
      return this._map ? { overlayMouseTarget: this._map.pane, floatPane: this._map.pane, overlayLayer: this._map.pane } : null;
    }
    getProjection() {
      const m = this._map;
      if (!m) return null;
      return {
        fromLatLngToDivPixel: (p) => m.toPixel(p),
        fromContainerPixelToLatLng: (p) => m.toLatLng(p.x, p.y),
      };
    }
  }

  const PLACES = [
    { match: "174 lake", text: "174 Lakeview Blvd E, Gulf Haven, FL, USA", formatted: "174 Lakeview Blvd E, Gulf Haven, FL 32400, USA", lat: 29.3712, lng: -82.2244 },
    { match: "12615", text: "12615 US-1, Pine Harbor, FL, USA", formatted: "12615 US-1, Pine Harbor, FL 32401, USA", lat: 29.4987, lng: -82.1361 },
  ];
  class Place {
    constructor(p) {
      this._p = p;
    }
    async fetchFields() {
      // A test can slow the place answer down (window.__fakeGoogle.placeDelayMs).
      const delay = window.__fakeGoogle.placeDelayMs || 0;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      this.formattedAddress = this._p.formatted;
      this.location = new LatLng(this._p.lat, this._p.lng);
      return { place: this };
    }
  }
  const places = {
    AutocompleteSessionToken: class {},
    AutocompleteSuggestion: {
      async fetchAutocompleteSuggestions(req) {
        window.__fakeGoogle.suggestionRequests = (window.__fakeGoogle.suggestionRequests || 0) + 1;
        const input = String(req.input || "").toLowerCase();
        const found = PLACES.filter((p) => input.includes(p.match) || p.text.toLowerCase().startsWith(input));
        return { suggestions: found.map((p) => ({ placePrediction: { text: { toString: () => p.text }, toPlace: () => new Place(p) } })) };
      },
    },
  };

  window.google = window.google || {};
  window.google.maps = { Map, LatLng, LatLngBounds, OverlayView, event: { clearInstanceListeners() {} }, places };
  const callback = params.get("callback");
  setTimeout(() => {
    if (callback && typeof window[callback] === "function") window[callback]();
    if (key.startsWith("bad") && typeof window.gm_authFailure === "function") setTimeout(() => window.gm_authFailure(), 30);
  });
})();
