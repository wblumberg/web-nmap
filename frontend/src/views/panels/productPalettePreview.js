import {getProductPreview} from '../../services/productPreviewStore.js';
import {previewGradient} from '../../domain/productPreviewMetadata.js';

const number = new Intl.NumberFormat('en', {maximumFractionDigits:6});
let tooltip, hideTimer;
const namespace = 'http://www.w3.org/2000/svg';
const gradients = new WeakMap();
const owners = new WeakMap();

function swatch(band) {
    const node = document.createElement('span');
    node.className = `ds-palette-band ds-palette-${band.kind}`;
    if (band.kind === 'line' || band.kind === 'symbols' && band.colors.length === 1) {
        const svg = document.createElementNS(namespace, 'svg');
        svg.setAttribute('viewBox','0 0 100 12');
        svg.setAttribute('preserveAspectRatio','none');
        band.colors.forEach((color, index) => {
            const line = document.createElementNS(namespace, 'line');
            line.setAttribute('x1',String(index*100/band.colors.length));
            line.setAttribute('x2',String((index+1)*100/band.colors.length));
            line.setAttribute('y1','6'); line.setAttribute('y2','6');
            line.setAttribute('stroke',color); line.setAttribute('stroke-width','2.5');
            if (band.dash && band.dash !== '-') line.setAttribute('stroke-dasharray',band.dash === ':' ? '1 3' : '5 3');
            svg.appendChild(line);
        });
        node.appendChild(svg);
    } else {
        if (!gradients.has(band.colors)) gradients.set(band.colors, previewGradient(band));
        node.style.backgroundImage = gradients.get(band.colors);
    }
    return node;
}

function getTooltip() {
    if (!tooltip) {
        tooltip = document.createElement('div');
        tooltip.id = 'ds-palette-tooltip';
        tooltip.className = 'ds-palette-tooltip';
        tooltip.setAttribute('role','tooltip');
        tooltip.hidden = true;
        tooltip.addEventListener('mouseenter', () => clearTimeout(hideTimer));
        tooltip.addEventListener('mouseleave', hide);
        document.body.appendChild(tooltip);
    }
    return tooltip;
}
function hide() {hideTimer = setTimeout(() => {if (tooltip) tooltip.hidden = true;}, 100);}
export function hideProductPalettePreview() {clearTimeout(hideTimer); if (tooltip) tooltip.hidden = true;}
export function scrollProductPalettePreview(event) {
    const focused = document.activeElement, owner = owners.get(focused);
    if (!owner) {hideProductPalettePreview(); return;}
    const rect = focused.getBoundingClientRect(), bounds = event.currentTarget.getBoundingClientRect();
    if (rect.bottom < bounds.top || rect.top > bounds.bottom) hideProductPalettePreview();
    else show(focused, owner.id, owner.product);
}

function show(anchor, id, product) {
    clearTimeout(hideTimer);
    const panel = getTooltip(), bands = getProductPreview(id);
    panel.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = product.label || id;
    panel.appendChild(title);
    if (!bands.length) {
        const note = document.createElement('p');
        note.textContent = 'This product uses symbols, feature colors, or a data-dependent scale.';
        panel.appendChild(note);
    }
    for (const band of bands) {
        const row = document.createElement('div');
        row.className = 'ds-palette-legend';
        const label = document.createElement('div');
        label.textContent = band.label || ({line:'Contours',symbols:'Wind symbols',categorical:'Member / category colors',pattern:'Hatching'}[band.kind] || 'Shading');
        row.append(label, swatch(band));
        const ticks = band.ticks?.length ? band.ticks : band.levels?.length ? [band.levels[0],band.levels.at(-1)] : [];
        if (ticks.length) {
            const values = document.createElement('div');
            values.className = 'ds-palette-values';
            // Keep a tooltip readable when a palette contains dozens of levels.
            values.textContent = ticks.filter(Number.isFinite).map(value => number.format(value)).join(' · ');
            row.appendChild(values);
        }
        if (band.names?.length) {
            const names = document.createElement('div');
            names.className = 'ds-palette-values';
            names.textContent = band.names.join(' · ');
            row.appendChild(names);
        }
        panel.appendChild(row);
    }
    panel.hidden = false;
    const rect = anchor.getBoundingClientRect();
    panel.style.left = `${Math.max(8,Math.min(window.innerWidth-panel.offsetWidth-8,rect.right-panel.offsetWidth))}px`;
    panel.style.top = `${Math.max(8,Math.min(window.innerHeight-panel.offsetHeight-8,rect.bottom+6))}px`;
}

export function createProductPalettePreview(id, product) {
    const bands = getProductPreview(id), node = document.createElement('span');
    node.className = 'ds-palette-preview';
    owners.set(node, {id, product});
    node.tabIndex = 0;
    node.setAttribute('role','img');
    node.setAttribute('aria-label',`Palette preview for ${product.label || id}`);
    node.setAttribute('aria-describedby','ds-palette-tooltip');
    if (bands.length) {
        bands.slice(0,4).forEach(band => node.appendChild(swatch(band)));
        if (bands.length>4) {
            const more = document.createElement('small'); more.textContent = `+${bands.length-4}`; node.appendChild(more);
        }
    } else {
        node.classList.add('ds-palette-variable'); node.textContent = '⋯';
    }
    node.addEventListener('mouseenter', () => show(node,id,product));
    node.addEventListener('focus', () => show(node,id,product));
    node.addEventListener('mouseleave', hide);
    node.addEventListener('blur', hide);
    node.addEventListener('keydown', event => {
        if (event.key==='Escape') {event.stopPropagation(); hideProductPalettePreview();}
        if (event.key==='Enter'||event.key===' ') {event.preventDefault(); node.closest('.ds-prod-item')?.click();}
    });
    return node;
}
