/**
 * ChartEngine.js - High-Performance Interactive Trading Chart Powered by TradingView Lightweight Charts
 * Features:
 *  - Ultra-lightweight (<50 KB gzip) native Canvas financial chart engine
 *  - Incremental live bar updates via series.update() without resetting zoom/pan
 *  - Area/Line Chart & Candlestick Chart (OHLC) with instant switching
 *  - Touch-friendly pan, pinch-to-zoom & crosshair price marker
 *  - Optional Volume histogram overlay pinned at bottom 22%
 */

function addChartSeries(chart, lwc, kind, opts = {}) {
    if (typeof chart.addSeries === 'function') {
        const seriesClassMap = {
            area: lwc.AreaSeries,
            candlestick: lwc.CandlestickSeries,
            histogram: lwc.HistogramSeries
        };
        const SeriesType = seriesClassMap[kind];
        if (SeriesType) {
            return chart.addSeries(SeriesType, opts);
        }
    }
    if (kind === 'area' && typeof chart.addAreaSeries === 'function') return chart.addAreaSeries(opts);
    if (kind === 'candlestick' && typeof chart.addCandlestickSeries === 'function') return chart.addCandlestickSeries(opts);
    if (kind === 'histogram' && typeof chart.addHistogramSeries === 'function') return chart.addHistogramSeries(opts);
    throw new Error(`Unsupported Lightweight Charts series type: ${kind}`);
}

export function normalizeChartCandles(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const deduped = new Map();

    for (const c of raw) {
        if (!c) continue;
        let sec = 0;
        if (typeof c.time === 'number') {
            sec = c.time > 1e12 ? Math.floor(c.time / 1000) : Math.floor(c.time);
        } else if (typeof c.time === 'string') {
            const ms = Date.parse(c.time);
            if (!isNaN(ms)) sec = Math.floor(ms / 1000);
        }
        if (!sec || isNaN(sec)) continue;

        const open = Number(c.open);
        const close = Number(c.close);
        if (isNaN(open) || isNaN(close)) continue;

        const rawHigh = Number(c.high);
        const rawLow = Number(c.low);
        const high = isNaN(rawHigh) ? Math.max(open, close) : Math.max(rawHigh, open, close);
        const low = isNaN(rawLow) ? Math.min(open, close) : Math.min(rawLow, open, close);
        const volume = Math.max(0, Number(c.volume) || 0);

        deduped.set(sec, { time: sec, open, high, low, close, volume });
    }

    return Array.from(deduped.values()).sort((a, b) => a.time - b.time);
}

export function getChartPriceFormat(samplePrice) {
    const p = Math.abs(Number(samplePrice) || 0);
    if (p > 0 && p < 0.01) return { type: 'price', precision: 6, minMove: 0.000001 };
    if (p > 0 && p < 1) return { type: 'price', precision: 4, minMove: 0.0001 };
    return { type: 'price', precision: 2, minMove: 0.01 };
}

class ChartEngine {
    constructor(containerId) {
        this.containerId = containerId;
        this.container = document.getElementById(containerId);
        this.chartType = 'line'; // 'line' or 'candlestick'
        this.showVolume = false; // Volume indicator is optional (default off for clean view)
        this.data = [];
        this.lwc = null;
        this.chart = null;
        this.mainSeries = null;
        this.volumeSeries = null;
        this._initialized = false;
        this._isRendering = false;
        this._pendingRender = false;
        this._resizeObserver = null;
        this._windowResizeHandler = null;
        this._resizeTimeout = null;
        this._clearHoverTimeout = null;
        this._lastWidth = 0;
        this._lastHeight = 0;

        // Incremental update tracking
        this._renderedChartType = null;
        this._renderedShowVolume = null;
        this._renderedFirstTime = null;
        this._renderedLastTime = null;
        this._renderedLength = 0;
        this._renderedIsUp = null;
        this._volumeByTime = new Map();
    }

    async init() {
        this.container = document.getElementById(this.containerId);
        if (!this.container) return;

        // Sleek initial loader
        this.container.innerHTML = `
            <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; height:100%; color:var(--text-muted); font-size:0.85rem; gap:0.5rem;">
                <span style="display:inline-block; animation:spin 1s linear infinite; font-size:1.25rem;">⟳</span>
                <span>Memuat Grafik Pasar...</span>
            </div>
        `;

        try {
            this.lwc = await import('lightweight-charts');
            if (!this.container) return;

            this.container.innerHTML = '';

            const width = Math.max(260, this.container.clientWidth || 320);
            const height = Math.max(260, this.container.clientHeight || 340);
            const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;

            this.chart = this.lwc.createChart(this.container, {
                width,
                height,
                layout: {
                    background: { type: this.lwc.ColorType?.Solid ?? 'solid', color: 'transparent' },
                    textColor: '#a1a1aa',
                    fontFamily: 'Inter, sans-serif',
                    fontSize: isMobile ? 10 : 11,
                    attributionLogo: true
                },
                grid: {
                    vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
                    horzLines: { color: 'rgba(255, 255, 255, 0.04)' }
                },
                rightPriceScale: {
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    scaleMargins: { top: 0.12, bottom: this.showVolume ? 0.25 : 0.1 }
                },
                timeScale: {
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    timeVisible: true,
                    secondsVisible: false,
                    rightOffset: 4
                },
                crosshair: {
                    mode: this.lwc.CrosshairMode?.Normal ?? 0,
                    vertLine: {
                        color: 'rgba(255, 255, 255, 0.28)',
                        width: 1,
                        style: this.lwc.LineStyle?.Dashed ?? 2
                    },
                    horzLine: {
                        color: 'rgba(255, 255, 255, 0.28)',
                        width: 1,
                        style: this.lwc.LineStyle?.Dashed ?? 2
                    }
                },
                handleScroll: {
                    mouseWheel: true,
                    pressedMouseMove: true,
                    horzTouchDrag: true,
                    vertTouchDrag: false
                },
                handleScale: {
                    axisPressedMouseMove: true,
                    mouseWheel: true,
                    pinch: true
                }
            });

            this.chart.subscribeCrosshairMove((param) => {
                if (!param || !param.time || !param.point || param.point.x < 0 || param.point.y < 0 || !this.mainSeries) {
                    this._clearHoverMarker(2500);
                    return;
                }
                const seriesData = param.seriesData?.get(this.mainSeries);
                if (!seriesData) return;

                const price = seriesData.close !== undefined ? seriesData.close : seriesData.value;
                if (typeof price !== 'number') return;

                const ts = typeof param.time === 'number' ? param.time * 1000 : Date.now();
                const d = new Date(ts);
                const timeLabel = d.toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false
                });
                const vol = this._volumeByTime.get(param.time) ?? null;
                this._updateHoverMarker(timeLabel, price, vol);
            });

            this._initialized = true;
            this._lastWidth = width;
            this._lastHeight = height;

            if (this.data && this.data.length > 0) {
                await this.render();
            }

            // Debounced resize handler to prevent layout loops and flickering
            this._handleResize = () => {
                if (!this.chart || !this.container) return;
                const currentWidth = this.container.clientWidth;
                const currentHeight = this.container.clientHeight;
                if (currentWidth <= 0 || currentHeight <= 0) return;

                if (Math.abs(currentWidth - this._lastWidth) < 3 && Math.abs(currentHeight - this._lastHeight) < 3) {
                    return;
                }

                this._lastWidth = currentWidth;
                this._lastHeight = currentHeight;

                if (this._resizeTimeout) cancelAnimationFrame(this._resizeTimeout);
                this._resizeTimeout = requestAnimationFrame(() => {
                    if (this.chart && this.container) {
                        this.chart.applyOptions({
                            width: currentWidth,
                            height: Math.max(240, currentHeight)
                        });
                    }
                });
            };

            this._windowResizeHandler = () => this._handleResize();
            window.addEventListener('resize', this._windowResizeHandler);

            if (typeof ResizeObserver !== 'undefined') {
                this._resizeObserver = new ResizeObserver(() => this._handleResize());
                this._resizeObserver.observe(this.container);
            }
        } catch (err) {
            console.error('Failed to initialize Lightweight Charts:', err);
            if (this.container) {
                this.container.innerHTML = `
                    <div style="display:flex; align-items:center; justify-content:center; height:100%; color:#ef4444; font-size:0.85rem;">
                        Gagal memuat pustaka grafik. Periksa koneksi internet.
                    </div>
                `;
            }
        }
    }

    setData(candles) {
        this.data = Array.isArray(candles) ? candles : [];
        if (!this._initialized || !this.chart) return;
        this.render();
    }

    setChartType(type) {
        if (type !== 'line' && type !== 'candlestick') return;
        if (this.chartType === type) return;
        this.chartType = type;
        this._syncTypeButtons();
        if (this._initialized && this.data && this.data.length > 0) {
            this.render();
        }
    }

    toggleChartType() {
        const next = this.chartType === 'line' ? 'candlestick' : 'line';
        this.setChartType(next);
        return next;
    }

    toggleVolume() {
        this.showVolume = !this.showVolume;
        this._syncVolumeButton();
        if (this._initialized && this.data && this.data.length > 0) {
            this.render();
        }
        return this.showVolume;
    }

    toggleMA() {
        return this.toggleVolume();
    }

    toggleBB() {
        return false;
    }

    injectPatterns(_pts) {}

    _syncTypeButtons() {
        const lineBtn = document.getElementById('btn-chart-type-line');
        const candleBtn = document.getElementById('btn-chart-type-candle');

        if (lineBtn && candleBtn) {
            if (this.chartType === 'line') {
                lineBtn.classList.add('active');
                lineBtn.style.background = 'var(--accent-primary)';
                lineBtn.style.color = '#000';
                lineBtn.style.fontWeight = '800';

                candleBtn.classList.remove('active');
                candleBtn.style.background = 'transparent';
                candleBtn.style.color = 'var(--text-muted)';
                candleBtn.style.fontWeight = '700';
            } else {
                candleBtn.classList.add('active');
                candleBtn.style.background = 'var(--accent-primary)';
                candleBtn.style.color = '#000';
                candleBtn.style.fontWeight = '800';

                lineBtn.classList.remove('active');
                lineBtn.style.background = 'transparent';
                lineBtn.style.color = 'var(--text-muted)';
                lineBtn.style.fontWeight = '700';
            }
        }
    }

    _syncVolumeButton() {
        const btn = document.getElementById('btn-toggle-volume');
        if (btn) {
            if (this.showVolume) {
                btn.style.background = 'rgba(16, 185, 129, 0.2)';
                btn.style.borderColor = 'rgba(16, 185, 129, 0.4)';
                btn.style.color = '#10b981';
                btn.style.fontWeight = '800';
            } else {
                btn.style.background = 'rgba(255, 255, 255, 0.04)';
                btn.style.borderColor = 'rgba(255, 255, 255, 0.08)';
                btn.style.color = 'var(--text-muted)';
                btn.style.fontWeight = '700';
            }
        }
    }

    _updateHoverMarker(time, price, volume = null) {
        if (this._clearHoverTimeout) {
            clearTimeout(this._clearHoverTimeout);
            this._clearHoverTimeout = null;
        }
        const markerWrap = document.getElementById('chart-hover-marker-info');
        const timeEl = document.getElementById('chart-hover-time');
        const priceEl = document.getElementById('chart-hover-price');

        if (markerWrap && timeEl && priceEl) {
            markerWrap.style.display = 'inline-flex';
            timeEl.textContent = time;
            const decimals = price < 0.01 ? 6 : (price < 1 ? 4 : 2);
            const formatted = new Intl.NumberFormat('en-US', {
                minimumFractionDigits: decimals,
                maximumFractionDigits: decimals
            }).format(price);

            let text = `$ ${formatted}`;
            if (volume !== null && volume !== undefined && volume > 0) {
                text += ` • Vol ${new Intl.NumberFormat('en-US').format(Math.round(volume))}`;
            }
            priceEl.textContent = text;
        }
    }

    _clearHoverMarker(delay = 0) {
        if (this._clearHoverTimeout) {
            clearTimeout(this._clearHoverTimeout);
            this._clearHoverTimeout = null;
        }
        const markerWrap = document.getElementById('chart-hover-marker-info');
        if (!markerWrap) return;

        if (delay > 0) {
            this._clearHoverTimeout = setTimeout(() => {
                markerWrap.style.display = 'none';
            }, delay);
        } else {
            markerWrap.style.display = 'none';
        }
    }

    _clearSeries() {
        if (!this.chart) return;
        if (this.mainSeries) {
            try { this.chart.removeSeries(this.mainSeries); } catch (_) {}
            this.mainSeries = null;
        }
        if (this.volumeSeries) {
            try { this.chart.removeSeries(this.volumeSeries); } catch (_) {}
            this.volumeSeries = null;
        }
    }

    async render() {
        if (!this.chart || !this.lwc || !this.container) return;
        const candles = normalizeChartCandles(this.data);
        if (candles.length === 0) return;

        if (this._isRendering) {
            this._pendingRender = true;
            return;
        }

        this._isRendering = true;

        try {
            const firstCandle = candles[0];
            const lastCandle = candles[candles.length - 1];
            const isUp = lastCandle.close >= firstCandle.close;

            this._volumeByTime.clear();
            for (const c of candles) {
                this._volumeByTime.set(c.time, c.volume);
            }

            const canIncrementalUpdate = Boolean(
                this.mainSeries &&
                this._renderedChartType === this.chartType &&
                this._renderedShowVolume === this.showVolume &&
                this._renderedFirstTime === firstCandle.time &&
                this._renderedLastTime !== null &&
                lastCandle.time >= this._renderedLastTime &&
                candles.length >= this._renderedLength &&
                candles.length <= this._renderedLength + 1 &&
                (this.chartType === 'candlestick' || this._renderedIsUp === isUp)
            );

            if (canIncrementalUpdate) {
                if (this.chartType === 'line') {
                    this.mainSeries.update({ time: lastCandle.time, value: lastCandle.close });
                } else {
                    this.mainSeries.update({
                        time: lastCandle.time,
                        open: lastCandle.open,
                        high: lastCandle.high,
                        low: lastCandle.low,
                        close: lastCandle.close
                    });
                }

                if (this.showVolume && this.volumeSeries) {
                    this.volumeSeries.update({
                        time: lastCandle.time,
                        value: lastCandle.volume,
                        color: lastCandle.close >= lastCandle.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'
                    });
                }

                this._renderedLastTime = lastCandle.time;
                this._renderedLength = candles.length;
                return;
            }

            // Full series rebuild on asset/timeframe/type/volume change
            this._clearSeries();

            const themeColor = isUp ? '#10b981' : '#ef4444';
            const topColor = isUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(239, 68, 68, 0.28)';
            const bottomColor = isUp ? 'rgba(16, 185, 129, 0.0)' : 'rgba(239, 68, 68, 0.0)';
            const priceFormat = getChartPriceFormat(lastCandle.close);

            this.chart.priceScale('right').applyOptions({
                scaleMargins: { top: 0.12, bottom: this.showVolume ? 0.25 : 0.1 }
            });

            if (this.chartType === 'line') {
                this.mainSeries = addChartSeries(this.chart, this.lwc, 'area', {
                    lineColor: themeColor,
                    topColor,
                    bottomColor,
                    lineWidth: 2,
                    priceFormat,
                    crosshairMarkerVisible: true,
                    crosshairMarkerRadius: 4
                });
                this.mainSeries.setData(candles.map(c => ({ time: c.time, value: c.close })));
            } else {
                this.mainSeries = addChartSeries(this.chart, this.lwc, 'candlestick', {
                    upColor: '#10b981',
                    downColor: '#ef4444',
                    borderVisible: false,
                    wickUpColor: '#10b981',
                    wickDownColor: '#ef4444',
                    priceFormat
                });
                this.mainSeries.setData(candles.map(c => ({
                    time: c.time,
                    open: c.open,
                    high: c.high,
                    low: c.low,
                    close: c.close
                })));
            }

            if (this.showVolume) {
                this.volumeSeries = addChartSeries(this.chart, this.lwc, 'histogram', {
                    priceFormat: { type: 'volume' },
                    priceScaleId: 'volume'
                });
                this.chart.priceScale('volume').applyOptions({
                    scaleMargins: { top: 0.78, bottom: 0 }
                });
                this.volumeSeries.setData(candles.map(c => ({
                    time: c.time,
                    value: c.volume,
                    color: c.close >= c.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'
                })));
            }

            this.chart.timeScale().fitContent();

            this._renderedChartType = this.chartType;
            this._renderedShowVolume = this.showVolume;
            this._renderedFirstTime = firstCandle.time;
            this._renderedLastTime = lastCandle.time;
            this._renderedLength = candles.length;
            this._renderedIsUp = isUp;
        } catch (err) {
            console.warn('Lightweight Charts render error:', err);
        } finally {
            this._isRendering = false;
            if (this._pendingRender) {
                this._pendingRender = false;
                this.render();
            }
        }
    }

    destroy() {
        if (this._clearHoverTimeout) {
            clearTimeout(this._clearHoverTimeout);
            this._clearHoverTimeout = null;
        }
        if (this._windowResizeHandler) {
            window.removeEventListener('resize', this._windowResizeHandler);
            this._windowResizeHandler = null;
        }
        if (this._resizeObserver) {
            this._resizeObserver.disconnect();
            this._resizeObserver = null;
        }
        if (this._resizeTimeout) {
            cancelAnimationFrame(this._resizeTimeout);
            this._resizeTimeout = null;
        }
        if (this.chart) {
            try { this.chart.remove(); } catch (_) {}
            this.chart = null;
        }
        this.mainSeries = null;
        this.volumeSeries = null;
        this._initialized = false;
        this._isRendering = false;
        this._pendingRender = false;
        this._renderedChartType = null;
        this._renderedShowVolume = null;
        this._renderedFirstTime = null;
        this._renderedLastTime = null;
        this._renderedLength = 0;
        this._renderedIsUp = null;
        this._volumeByTime.clear();
        this._clearHoverMarker();
    }
}

export default ChartEngine;
