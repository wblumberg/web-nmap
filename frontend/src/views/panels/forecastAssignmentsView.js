import {createWorkspaceCapture, createResponseFingerprint} from '../../services/forecastDraftCapture.js';
import {recordDiagnostic} from '../../services/mapDiagnostics.js';
import { forecastRequest as request, saveDownload, forecastNow } from '../../services/forecastClient.js';
import { completion, taskEditor, taskStatus, taskContext, deadlineState, packageCard, taskCardText, packageTimeline, taskTimeline, packageReadiness, taskIssues } from '../../domain/forecastAssignments.js';
import forecastStylesUrl from './forecastRequests.css';

// Assignment responses use the existing drawing editor. A workspace includes
// unfinished vertices; the collection contains only finished GeoJSON features.
export function initForecastAssignments(map, editor) {
    if (!document.querySelector('#forecast-requests-styles')) {
        const stylesheet = document.createElement('link');
        stylesheet.id = 'forecast-requests-styles';
        stylesheet.rel = 'stylesheet';
        stylesheet.href = forecastStylesUrl;
        document.head.appendChild(stylesheet);
    }
    const toolbar = document.querySelector('#toolbar-buttons');
    const toggle = document.createElement('button');
    toggle.id = 'btn-forecasts'; toggle.className = 'toolbar-btn';
    toggle.innerHTML = '<span class="nawips-toolbar-icon" aria-hidden="true" style="aspect-ratio: 1"></span>';
    const toolbarIcon = new URL('../../../public/assets/icons/forecast-packages.svg', import.meta.url).href;
    toggle.firstElementChild.style.setProperty('--nawips-icon-mask', `url("${toolbarIcon}")`);
    toggle.title = 'Forecast Package Submission';
    toggle.setAttribute('aria-label', 'Forecast packages');
    toggle.setAttribute('aria-pressed', 'false');
    toolbar.appendChild(toggle);
    const panel = document.createElement('aside');
    panel.id = 'forecast-assignments'; panel.hidden = true;
    const iconPaths = {
        packages:'<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
        tasks:'<path d="m3 6 2 2 4-4M3 13l2 2 4-4M13 6h8M13 13h8M4 21h17"/>',
        clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        map:'<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2V5ZM9 3v16M15 5v16"/>',
        archive:'<path d="M3 4h18v5H3V4ZM5 9v12h14V9M10 13h4"/>',
        save:'<path d="M4 3h13l4 4v14H4V3ZM8 3v6h8V3M8 21v-8h9v8"/>',
        send:'<path d="m3 3 18 9-18 9 4-9-4-9ZM7 12h14"/>',
        refresh:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5 8a7 7 0 0 1 12-3l3 3M4 16l3 3a7 7 0 0 0 12-3"/>',
        back:'<path d="m14 6-6 6 6 6M8 12h13"/>',
        fold:'<path d="M4 4h16M4 20h16m4-12 4 3 4-3m-8 8 4-3 4 3"/>',
        download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
        lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/>',
        trash:'<path d="M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7M14 10v7"/>',
    };
    const icon = name => `<svg class="fa-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]}</svg>`;
    panel.innerHTML = `
      <header class="fa-titlebar">
        <strong>${icon('packages')} FORECAST PACKAGES</strong>
        <div class="fa-header-actions">
          <button data-action="refresh" title="Refresh packages" aria-label="Refresh packages">${icon('refresh')}</button>
          <button data-action="back" title="Back to packages" aria-label="Back to packages" hidden>${icon('back')}</button>
          <button data-action="fold" title="Collapse or expand all sections" aria-label="Collapse or expand all sections">${icon('fold')}</button>
          <button data-action="close" title="Close forecast packages" aria-label="Close forecast packages">×</button>
        </div>
      </header>
      <div class="fa-deadline" data-field="deadline" data-state="idle">
        ${icon('clock')}
        <div><span data-field="deadline-label" role="status">Choose a forecast package</span>
          <span data-field="deadline-due"></span></div>
        <span data-field="countdown" role="timer" aria-live="off">—</span>
      </div>
      <div class="fa-scroll">
        <section class="fa-section" data-section="packages">
          <div class="fa-browser-heading">PACKAGES <span data-field="package-count" class="fa-section-count">0</span></div>
          <div class="fa-section-body">
            <div class="fa-package-tools">
              <input data-field="package-search" type="search" maxlength="200" aria-label="Search packages or regions" placeholder="Search packages or regions">
              <div class="fa-package-filters" role="group" aria-label="Package availability">
                <button data-filter="open" aria-pressed="true">Open</button><button data-filter="closed" aria-pressed="false">Closed</button><button data-filter="all" aria-pressed="false">All</button>
              </div>
            </div>
            <div data-field="assignments" class="fa-package-list" role="group" aria-label="Available forecast packages"></div>
            <p data-field="package-empty" class="fa-verification-note" hidden>No packages match this view.</p>
            <button data-action="more-packages" class="fa-more" hidden>Load more packages</button>
          </div>
        </section>
        <section data-field="work" hidden>
          <div class="fa-package-heading"><h3 data-field="title"></h3><span data-field="package-lock" class="fa-package-lock" hidden>${icon('lock')} Locked</span><p data-field="details"></p></div>
          <details class="fa-section" data-section="tasks" open>
            <summary>${icon('tasks')} FORECAST TASKS <span data-field="task-count" class="fa-section-count"></span></summary>
            <div class="fa-section-body">
              <div data-field="timeline-axis" class="fa-timeline-axis" aria-label="Full package forecast period, UTC"></div>
              <div data-field="tasks" class="fa-task-list" role="group" aria-label="Forecast tasks"></div>
              <p class="fa-verification-note">Bars share the full package period · Z = UTC<br>Done = complete · None = no area/event</p>
            </div>
          </details>
          <details class="fa-section" data-section="tools">
            <summary>${icon('fold')} FORECAST TOOLS <span data-field="validation-count" class="fa-section-count">Not checked</span></summary>
            <div class="fa-section-body">
              <div class="fa-tool-grid">
                <button data-action="region">${icon('map')} Focus region</button>
                <button data-action="validate">${icon('tasks')} Check validity</button>
                <button data-action="backup">${icon('download')} Back up draft</button>
                <button data-action="delete-draft" class="fa-tool-delete">${icon('trash')} Delete draft</button>
              </div>
              <div class="fa-region-style"><label>Outline color <input data-field="region-color" type="color" aria-label="Forecast region outline color"></label><button data-action="reset-region-color" type="button">Reset</button></div>
              <p data-field="validation-summary" role="status">Save or check the package to assess forecast validity.</p>
              <button data-action="collection" hidden>${icon('archive')} Download collected forecasts</button>
              <p data-field="validation-scope" class="fa-verification-note"></p>
              <p class="fa-verification-note">Logical validity only. No observations or forecast skill verification.</p>
              <p data-field="retention" class="fa-verification-note"></p>
            </div>
          </details>
          <section class="fa-receipt-section" data-section="history" hidden>
            <div class="fa-latest-receipt"><p data-field="receipt" role="status"></p>
              <button data-action="receipt" title="Download latest submission" aria-label="Download latest submission">${icon('download')}</button>
              <button data-action="history" aria-expanded="false">History <span data-field="receipt-count">0</span></button>
            </div>
            <div data-field="submissions" class="fa-revision-list" hidden></div>
          </section>
        </section>
      </div>
      <p data-field="message" class="fa-message" role="status" aria-live="polite"></p>
      <footer data-field="footer" hidden>
        <p data-field="progress"></p><p data-field="submit-hint" role="status"></p><p data-field="saved" role="status" aria-live="polite"></p>
        <div class="fa-row"><button data-action="save">${icon('save')} Save draft</button><button data-action="submit" class="fa-submit">${icon('send')} Submit package</button></div>
      </footer>`;
    document.body.appendChild(panel);
    const field = name => panel.querySelector(`[data-field="${name}"]`);
    const action = name => panel.querySelector(`[data-action="${name}"]`);
    const section = name => panel.querySelector(`[data-section="${name}"]`);
    const defaultRegionColor = '#35e6df', regionColorKey = 'webnmap.forecast-region-color';
    let regionColor = defaultRegionColor;
    try {
        const stored = localStorage.getItem(regionColorKey);
        if (/^#[0-9a-f]{6}$/i.test(stored || '')) regionColor = stored;
    } catch { /* The picker still works without browser storage. */ }
    field('region-color').value = regionColor;
    function setRegionColor(color) {
        if (!/^#[0-9a-f]{6}$/i.test(color)) return;
        regionColor = color; field('region-color').value = color;
        if (map.getLayer('forecast-assignment-region')) map.setPaintProperty('forecast-assignment-region','line-color',color);
        try { localStorage.setItem(regionColorKey,color); } catch { /* Session preference still applies. */ }
    }
    field('region-color').addEventListener('input',event=>setRegionColor(event.target.value));
    action('reset-region-color').onclick = () => setRegionColor(defaultRegionColor);
    let capabilities = null, assignment = null, activeTask = null, responses = {}, revision = 0;
    let freeWorkspace = null, lastWorkspace = '', saved = '{}', saving = null, suspended = false;
    let pendingKey = null, saveTimer = null, busy = false;
    let draftPolicy = {maxBytes:5*1024*1024,canSave:true};
    let validationReport = null, validationFingerprint = null;
    let ownSubmissions = [];
    const locked = () => Boolean(assignment && (deadlineState(assignment,forecastNow()).blocksSubmission || draftPolicy.canSubmit === false || !draftPolicy.canSave));
    let packageItems = [], packageFilter = 'open', packageSearch = '', packageRequest = 0, packageTimer = null;
    const message = text => { field('message').textContent = text; };
    const path = suffix => `/assignments/${assignment.id}${suffix}`;
    const recoveryKey = () => `webnmap.forecast-draft.${capabilities.userId}.${assignment.id}`;
    const responseFingerprint = createResponseFingerprint();
    const workspaceCapture = createWorkspaceCapture(editor);
    const fingerprint = () => responseFingerprint.read(responses);
    const tooltip = document.createElement('div');
    tooltip.id = 'forecast-task-tooltip'; tooltip.className = 'fa-task-tooltip';
    tooltip.setAttribute('role','tooltip'); tooltip.hidden = true;
    document.body.appendChild(tooltip);
    let tooltipTimer = null, tooltipCard = null;
    function hideTooltip() {
        clearTimeout(tooltipTimer);
        tooltipCard?.querySelectorAll('[aria-describedby]').forEach(node=>node.removeAttribute('aria-describedby'));
        tooltipCard = null; tooltip.hidden = true;
    }
    function showTooltip(card) {
        clearTimeout(tooltipTimer);
        if (!card?.isConnected || panel.hidden) return;
        const task = assignment?.tasks.find(item=>item.id === card.dataset.taskCard);
        if (!task) return;
        hideTooltip(); tooltipCard = card;
        const context = taskContext(assignment,task);
        const title = document.createElement('strong'); title.textContent = taskCardText(assignment,task).title;
        const period = document.createElement('p'); period.textContent = `${context.period} · ${task.required ? 'Required' : 'Optional'}`;
        const details = document.createElement('dl');
        function row(label,value) {
            const dt = document.createElement('dt'), dd = document.createElement('dd');
            dt.textContent = label; dd.textContent = value; details.append(dt,dd);
        }
        row(context.instant ? 'Valid at' : 'Valid period',context.start + (context.instant ? '' : ` → ${context.end}`));
        const region = assignment.definition.regions.find(item=>item.id === task.regionId);
        row('Forecast region',context.region);
        if (region?.description) row('Domain',region.description);
        if (task.verticalLayer) row('Vertical layer',task.verticalLayer.label || task.verticalLayer.id);
        const forecast = assignment.definition.products.find(product=>product.id === task.productId)?.forecast;
        let meaning = context.support?.radiusKm ? `Within ${context.support.radiusKm} km of a point`
            : context.support?.radiusMiles ? `Within ${context.support.radiusMiles} miles of a point` : null;
        if (forecast?.representation === 'probability_zones') meaning = `${meaning ? meaning+'. ' : ''}Exact probability zones; outside drawn areas: ${forecast.outsideProbability*100}%.`;
        if (meaning) row('Probability meaning',meaning);
        tooltip.replaceChildren(title,period,details);
        const issues = taskIssues(validationReport,task.id);
        if (issues.length) {
            const heading = document.createElement('h4'); heading.textContent = 'Forecast validity';
            const list = document.createElement('ul'); list.className = 'fa-tooltip-issues';
            for (const issue of issues) {
                const item = document.createElement('li'); item.dataset.severity = issue.severity;
                item.textContent = `${issue.severity === 'error' ? 'Error' : 'Pending'}: ${issue.message}`;
                list.append(item);
            }
            tooltip.append(heading,list);
        }
        card.querySelectorAll('button,input').forEach(node=>node.setAttribute('aria-describedby',tooltip.id));
        tooltip.hidden = false;
        const anchor = card.getBoundingClientRect(), rect = tooltip.getBoundingClientRect();
        const left = anchor.left-rect.width-12;
        tooltip.style.left = `${Math.max(8,Math.min(window.innerWidth-rect.width-8,left >= 8 ? left : anchor.left))}px`;
        tooltip.style.top = `${Math.max(8,Math.min(window.innerHeight-rect.height-8,left >= 8 ? anchor.top : anchor.bottom+8))}px`;
    }
    const scheduleHideTooltip = () => { clearTimeout(tooltipTimer); tooltipTimer = setTimeout(hideTooltip,140); };
    field('tasks').addEventListener('pointerover',event=>{
        const card = event.target.closest('[data-task-card]');
        if (!card || card.contains(event.relatedTarget)) return;
        clearTimeout(tooltipTimer); tooltipTimer = setTimeout(()=>showTooltip(card),180);
    });
    field('tasks').addEventListener('pointerout',event=>{
        const card = event.target.closest('[data-task-card]');
        if (card && !card.contains(event.relatedTarget)) scheduleHideTooltip();
    });
    field('tasks').addEventListener('focusin',event=>showTooltip(event.target.closest('[data-task-card]')));
    field('tasks').addEventListener('focusout',event=>{
        if (!event.target.closest('[data-task-card]')?.contains(event.relatedTarget)) scheduleHideTooltip();
    });
    tooltip.addEventListener('pointerenter',()=>clearTimeout(tooltipTimer));
    tooltip.addEventListener('pointerleave',scheduleHideTooltip);
    document.addEventListener('keydown',event=>{ if (event.key === 'Escape') hideTooltip(); });
    document.addEventListener('scroll',event=>{ if (!tooltip.contains(event.target)) hideTooltip(); },true);
    window.addEventListener('resize',hideTooltip);
    panel.addEventListener('toggle',hideTooltip,true);
    function setBusy(value) {
        busy = value;
        document.body.classList.toggle('forecast-transition',value);
        field('assignments').inert = field('tasks').inert = value;
        for (const input of field('tasks').querySelectorAll('input')) input.disabled = value || locked();
        for (const name of ['back','refresh','submit','delete-draft','validate','backup']) action(name).disabled = value;
        action('save').disabled = value || locked();
        renderDeadline();
        document.querySelector('#pg-panel').inert = value || locked();
    }
    function renderDeadline() {
        const becameLocked = locked() && !document.body.classList.contains('forecast-locked');
        document.body.classList.toggle('forecast-locked',locked());
        if (becameLocked) capture(true); // Preserve the last unsaved editor state for backup.
        const state = deadlineState(assignment,forecastNow());
        field('deadline').dataset.state = state.state;
        if (field('deadline-label').textContent !== state.label) field('deadline-label').textContent = state.label;
        field('countdown').textContent = state.display;
        const currentReport = validationReport && validationFingerprint === fingerprint() ? validationReport : null;
        const readiness = packageReadiness(assignment,responses,currentReport);
        const reason = busy || saving ? 'Saving or checking the current draft…'
            : suspended ? 'Reload the server draft to resolve the editing conflict.'
            : state.blocksSubmission || !draftPolicy.canSave || draftPolicy.canSubmit === false ? 'This package is closed to submissions.'
            : readiness.reason;
        action('submit').disabled = busy || Boolean(saving) || suspended || !draftPolicy.canSave || draftPolicy.canSubmit === false || state.blocksSubmission || !readiness.ready;
        action('submit').title = reason;
        field('submit-hint').textContent = reason;
        document.body.classList.toggle('forecast-locked',locked());
        document.querySelector('#pg-panel').inert = busy || locked();
        action('save').disabled = busy || locked();
        action('delete-draft').disabled = busy || locked();
        for (const input of field('tasks').querySelectorAll('input')) input.disabled = busy || locked();
        field('package-lock').hidden = !locked();
    }
    function recoverableCopy() {
        const expiresAt = draftPolicy.expiresAt || new Date(Math.min(Date.now()+30*86400000,
            draftPolicy.draftWindowEndsAt ? Date.parse(draftPolicy.draftWindowEndsAt) : Infinity)).toISOString();
        try { localStorage.setItem(recoveryKey(), JSON.stringify({revision,responses,expiresAt,unsaved:fingerprint() !== saved})); }
        catch { field('saved').textContent = 'Browser backup unavailable. Save to the server or download a backup.'; }
    }
    function changed() {
        responseFingerprint.invalidate();
        pendingKey = null; validationReport = null;
        recoverableCopy(); renderProgress(); renderValidation();
        field('saved').textContent = 'Unsaved changes';
        clearTimeout(saveTimer);
        if (!suspended && !locked()) saveTimer = setTimeout(() => run(save), 2000);
    }
    function showRetention(policy) {
        draftPolicy = {maxBytes:5*1024*1024,canSave:true,...policy};
        const format = value => new Date(value).toLocaleString(undefined,{timeZoneName:'short'});
        field('retention').textContent = draftPolicy.expiresAt
            ? `Draft expires ${format(draftPolicy.expiresAt)}. Limit: 5 MiB.`
            : draftPolicy.canSave ? 'Drafts expire after 30 days without an edit. Limit: 5 MiB.'
                : 'Package locked. Saved drafts remain available until their recovery period ends.';
        if (draftPolicy.draftWindowEndsAt && draftPolicy.canSave) field('retention').textContent += ` Closed-package cleanup: ${format(draftPolicy.draftWindowEndsAt)}.`;
        action('save').disabled = busy || locked();
        for (const input of field('tasks').querySelectorAll('input')) input.disabled = busy || locked();
        renderDeadline();
    }
    function capture(force=false) {
        if (!activeTask || locked() && !force) return;
        const started = performance.now();
        const snapshot = workspaceCapture.read(force);
        if (!snapshot) return;
        let collectionMs = 0, changedWorkspace = false;
        try {
            if (snapshot.serialized === lastWorkspace) {workspaceCapture.commit(snapshot); return;}
            const collectionStarted = performance.now();
            const collection = editor.getCollection();
            collectionMs = performance.now() - collectionStarted;
            responses[activeTask.id] = {status:'draft', notes:responses[activeTask.id]?.notes || '',
                workspace:snapshot.workspace, collection};
            lastWorkspace = snapshot.serialized;
            workspaceCapture.commit(snapshot);
            changedWorkspace = true;
            changed();
        } finally {
            // Diagnostics contain timings/counts only, never draft content or
            // account/task identifiers. An observer must not interrupt saving.
            try {recordDiagnostic('forecast-draft-capture', {durationMs:performance.now()-started,
                workspaceReadMs:snapshot.durationMs, collectionMs, changed:changedWorkspace,
                serializedCharacters:snapshot.serialized.length, forced:force});} catch {}
        }
    }

    function renderProgress() {
        if (!assignment) return;
        hideTooltip();
        const focus = document.activeElement;
        const focusedTask = field('tasks').contains(focus) ? (focus.dataset.taskId || focus.dataset.responseTask) : null;
        const focusedResponse = focus.dataset?.response;
        const progress = completion(assignment,responses);
        const status = {unstarted:'Not started',draft:'In progress',complete:'Complete',attention:'Needs attention'}[
            taskStatus(activeTask,responses[activeTask?.id],validationReport).key];
        field('progress').textContent = `${progress.completed} / ${progress.total} required tasks marked complete · ${status}`;
        field('task-count').textContent = `${progress.completed}/${progress.total}`;
        const range = packageTimeline(assignment);
        field('timeline-axis').hidden = !range;
        field('timeline-axis').replaceChildren(...(range?.ticks || []).map(tick=>{
            const label = document.createElement('span'); label.textContent = tick.label; return label;
        }));
        field('tasks').replaceChildren(...assignment.tasks.map((task,index) => {
            const response = responses[task.id];
            const state = taskStatus(task,response,validationReport);
            const text = taskCardText(assignment,task);
            const card = document.createElement('div');
            card.className = `fa-task fa-status-${state.key}`; card.dataset.taskCard = task.id;
            card.dataset.selected = String(task.id === activeTask?.id);
            card.dataset.validity = validationReport?.tasks?.[task.id]?.status || 'unchecked';
            const select = document.createElement('button');
            select.type = 'button'; select.dataset.taskId = task.id; select.className = 'fa-task-select';
            select.setAttribute('aria-pressed',String(task.id === activeTask?.id));
            const title = document.createElement('strong'); title.textContent = `${index+1}. ${text.title}`;
            const detail = document.createElement('span'); detail.className = 'fa-task-detail'; detail.textContent = text.detail;
            const badge = document.createElement('span'); badge.className = 'fa-task-status';
            badge.textContent = state.key === 'complete' ? response.status === 'none' ? 'No area / event' : 'Complete'
                : {unstarted:'Not started',draft:'In progress',attention:'Needs attention'}[state.key];
            const validity = validationReport?.tasks?.[task.id]?.status;
            badge.textContent += validity === 'valid' ? ' · Valid' : validity === 'invalid' ? ' · Invalid' : ' · Not validated';
            select.append(title,detail,badge);
            const interval = taskTimeline(task,range);
            if (interval) {
                const timeline = document.createElement('span'); timeline.className = 'fa-task-timeline';
                const caption = document.createElement('span'); caption.className = 'fa-timeline-caption'; caption.textContent = interval.label;
                const track = document.createElement('span'); track.className = 'fa-timeline-track'; track.setAttribute('aria-hidden','true');
                const bar = document.createElement('span'); bar.className = `fa-timeline-bar${interval.instant ? ' fa-timeline-instant' : ''}`;
                bar.style.left = `${interval.left}%`; bar.style.width = `${interval.width}%`;
                track.append(bar); timeline.append(caption,track); select.append(timeline);
                select.setAttribute('aria-label',`${text.full}. ${interval.full}. ${badge.textContent}`);
            }
            const checks = document.createElement('div'); checks.className = 'fa-task-checks';
            for (const [kind,label,description] of [['complete','Done','Mark complete'],['none','None','No forecast area / event']]) {
                const wrapper = document.createElement('label');
                const input = document.createElement('input'); input.type = 'checkbox';
                input.dataset.responseTask = task.id; input.dataset.response = kind;
                input.setAttribute('aria-label',`${description}: ${text.full}`);
                input.checked = kind === 'complete' ? ['complete','none'].includes(response?.status) : response?.status === 'none';
                input.disabled = busy || locked();
                wrapper.append(input,document.createTextNode(label)); checks.append(wrapper);
            }
            card.append(select,checks); return card;
        }));
        if (focusedTask) {
            const selector = focusedResponse ? `[data-response-task="${CSS.escape(focusedTask)}"][data-response="${focusedResponse}"]`
                : `[data-task-id="${CSS.escape(focusedTask)}"]`;
            field('tasks').querySelector(selector)?.focus({preventScroll:true});
        }
        renderDeadline();
    }
    async function save(recheckUnchanged=true) {
        capture();
        if (!assignment) return;
        if (fingerprint() === saved) {
            // Reverting an edit can match the stored draft without a new PUT.
            // Refresh its cleared pass so Save still restores submission readiness.
            if (recheckUnchanged && !validationReport && draftPolicy.canSave && !suspended) {
                const checked = saved, checkedRevision = revision;
                const result = await request(path('/validate'),{method:'POST',body:{expectedRevision:checkedRevision}});
                if (result.revision === revision && checkedRevision === revision && checked === fingerprint()) {
                    adoptValidation(result,checked);
                    field('saved').textContent = `Saved to server · draft ${revision}`;
                }
            }
            return;
        }
        if (!draftPolicy.canSave) throw new Error('This closed package’s draft recovery period has ended. Download a backup to keep local work.');
        if (locked()) throw new Error('This package is locked. Download a backup to keep any unsaved work.');
        if (suspended) throw new Error('This draft changed in another tab. Download a backup, then refresh the forecast package to reload its server draft.');
        if (saving) { await saving; return save(recheckUnchanged); }
        const sent = fingerprint();
        const body = {expectedRevision:revision,responses:JSON.parse(sent)};
        if (new Blob([JSON.stringify(body)]).size > draftPolicy.maxBytes) {
            field('saved').textContent = 'Not saved: draft exceeds the 5 MiB limit.';
            throw new Error('Draft exceeds the 5 MiB limit. Download a backup, then remove drawings or notes before saving.');
        }
        field('saved').textContent = 'Saving…';
        saving = (async () => {
            try {
                const result = await request(path('/draft'), {method:'PUT',body});
                revision = result.revision; saved = sent;
                if (fingerprint() === sent) adoptValidation(result,sent);
                showRetention(result);
                recoverableCopy();
                field('saved').textContent = fingerprint() === saved ? `Saved to server · draft ${revision}` : 'Unsaved changes';
                message('');
            } catch (error) {
                if (error.status === 409) suspended = true;
                if (error.status === 410) showRetention({...draftPolicy,expiresAt:null,canSave:false});
                if (error.status === 423) showRetention({...draftPolicy,canSave:false,canSubmit:false});
                field('saved').textContent = `Not saved: ${error.message}`;
                throw error;
            } finally { saving = null; renderDeadline(); }
        })();
        await saving;
        if (fingerprint() !== saved) return save(recheckUnchanged);
    }
    async function run(work) {
        try { await work(); } catch (error) {
            if (error.validation) { adoptValidation({validation:error.validation},fingerprint()); section('tools').open=true; }
            message(error.message); renderProgress();
        }
    }
    function showRegion(focus=false) {
        const region = assignment?.definition.regions.find(item => item.id === activeTask?.regionId);
        const data = {type:'FeatureCollection',features:region ? [{type:'Feature',properties:{},geometry:region.geometry}] : []};
        if (!map.getSource('forecast-assignment-region')) {
            map.addSource('forecast-assignment-region', {type:'geojson',data});
            map.addLayer({id:'forecast-assignment-region-halo',type:'line',source:'forecast-assignment-region',paint:{'line-color':'#101526','line-width':5,'line-opacity':0.9,'line-dasharray':[2,1.5]}});
            map.addLayer({id:'forecast-assignment-region',type:'line',source:'forecast-assignment-region',paint:{'line-color':regionColor,'line-width':2.5,'line-dasharray':[4,3]}});
        } else map.getSource('forecast-assignment-region').setData(data);
        if (focus && region) {
            const bounds = [[Infinity,Infinity],[-Infinity,-Infinity]];
            const walk = value => {
                if (typeof value[0] === 'number') {
                    bounds[0][0] = Math.min(bounds[0][0],value[0]); bounds[0][1] = Math.min(bounds[0][1],value[1]);
                    bounds[1][0] = Math.max(bounds[1][0],value[0]); bounds[1][1] = Math.max(bounds[1][1],value[1]);
                } else value.forEach(walk);
            };
            walk(region.geometry.coordinates);
            map.fitBounds(bounds, {padding:100,maxZoom:7});
        }
    }
    function selectTask(id) {
        capture();
        activeTask = assignment.tasks.find(task => task.id === id);
        const response = responses[id] || {};
        editor.setWorkspace(response.workspace || {}, taskEditor(assignment,activeTask));
        editor.open();
        lastWorkspace = JSON.stringify(editor.getWorkspace());
        workspaceCapture.reset();

        showRegion(); renderProgress();
    }
    async function loadAssignment(id) {
        if (busy) return;
        setBusy(true);
        try {
            await save();
            const [next, draft] = await Promise.all([request(`/assignments/${id}`),request(`/assignments/${id}/draft`)]);
            if (!assignment) freeWorkspace = editor.getWorkspace();
            assignment = next; activeTask = null; responses = draft.responses; revision = draft.revision;
            saved = fingerprint(); suspended = false; pendingKey = null;
            adoptValidation(draft,saved);
            showRetention(draft);
            try {
                const recovery = JSON.parse(localStorage.getItem(recoveryKey()));
                if (recovery?.expiresAt && Date.parse(recovery.expiresAt) <= Date.now()) localStorage.removeItem(recoveryKey());
                else if (draftPolicy.canSave && recovery?.unsaved && JSON.stringify(recovery.responses) !== saved
                    && window.confirm('This browser has a different draft backup. Restore it for review? The server draft will remain unchanged until you save.')) {
                    responses = recovery.responses;
                    // Always base the next save on the server revision just loaded.
                    changed();
                }
            } catch { /* Server draft still works when browser storage is unavailable. */ }
            field('title').textContent = assignment.title;
            const format = value => new Date(value).toLocaleString('en-US',{timeZone:'UTC',timeZoneName:'short',
                year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
            field('details').textContent = `Reference: ${format(assignment.referenceTime)}`;
            field('work').hidden = field('footer').hidden = false;
            section('packages').hidden = true; action('back').hidden = false;
            markSelectedPackage(id);
            action('collection').hidden = !capabilities.canPublish || assignment.ownerId !== capabilities.userId;
            field('receipt').textContent = '';
            field('saved').textContent = fingerprint() === saved ? `Server draft ${revision} loaded` : 'Recovered draft · unsaved changes';
            field('deadline-due').textContent = assignment.deadline ? `Due ${format(assignment.deadline)}` : '';
            renderDeadline();
            selectTask(assignment.tasks[0].id);
            message(assignment.active === false ? 'This package has been removed or replaced. Its drafts can be downloaded before they expire.' : 'Complete the tasks below and submit your forecast package.');
            await receipts();
        } finally { setBusy(false); }
    }
    async function receipts() {
        const result = await request(path('/submissions'));
        ownSubmissions = result.submissions.filter(item=>String(item.user_id) === String(capabilities.userId)).sort((a,b)=>b.revision-a.revision);
        field('receipt-count').textContent = ownSubmissions.length;
        section('history').hidden = !ownSubmissions.length;
        const format = item => `Revision ${item.revision} · ${new Date(item.submitted_at).toLocaleString('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})} UTC${item.late ? ' · late' : ''}`;
        field('receipt').textContent = ownSubmissions.length ? `Submitted · ${format(ownSubmissions[0])}` : '';
        action('history').hidden = ownSubmissions.length < 2;
        field('submissions').hidden = true; action('history').setAttribute('aria-expanded','false');
        field('submissions').replaceChildren(...ownSubmissions.slice(1).map(item=>{
            const button = document.createElement('button'); button.type='button';
            button.innerHTML=icon('download'); button.append(document.createTextNode(format(item)));
            button.onclick=()=>run(async()=>saveDownload(await request(`/submissions/${item.id}`,{download:true}),`forecast-${item.id}.json`));
            return button;
        }));
    }
    function markSelectedPackage(id) {
        for (const button of field('assignments').querySelectorAll('button')) button.setAttribute('aria-pressed',String(button.dataset.packageId === id));
    }
    function renderPackages() {
        field('assignments').replaceChildren(...packageItems.map(item => {
            const info = packageCard(item,forecastNow());
            const button = document.createElement('button');
            button.type = 'button'; button.dataset.packageId = item.id; button.className = 'fa-package';
            button.dataset.closed = String(info.closed); button.dataset.stage = info.stage;
            const title = document.createElement('strong'); title.textContent = info.title;
            const due = document.createElement('span'); due.className = 'fa-package-due'; due.textContent = info.due;
            const valid = document.createElement('span'); valid.textContent = `Valid ${info.valid}`;
            const regions = document.createElement('span'); regions.textContent = `${info.regions} · ${info.count}`;
            regions.title = info.regionTitle;
            const status = document.createElement('span'); status.className = 'fa-package-stage';
            if (info.closed) { status.innerHTML = icon('lock'); status.append(document.createTextNode(' Locked · ')); }
            status.append(document.createTextNode(info.stageLabel));
            button.append(title,status,due,valid,regions); return button;
        }));
        field('package-count').textContent = packageItems.length + (action('more-packages').hidden ? '' : '+');
        field('package-empty').hidden = packageItems.length > 0;
        markSelectedPackage(assignment?.id);
    }
    async function loadPackages(append=false) {
        const token = ++packageRequest;
        const offset = append ? packageItems.length : 0;
        const params = new URLSearchParams({status:packageFilter,q:packageSearch,limit:'25',offset:String(offset)});
        action('more-packages').disabled = true;
        try {
            const result = await request(`/assignments?${params}`);
            if (token !== packageRequest) return;
            packageItems = append ? [...new Map([...packageItems,...result.assignments].map(item=>[item.id,item])).values()] : result.assignments;
            action('more-packages').hidden = !result.hasMore;
            renderPackages();
        } finally { if (token === packageRequest) action('more-packages').disabled = false; }
    }
    async function refresh() {
        capabilities = await request('/capabilities');
        await loadPackages();
        message(assignment ? '' : packageItems.length ? 'Choose a forecast package to begin or resume.' : 'No forecast packages match this view.');
    }
    toggle.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        toggle.classList.toggle('active', !panel.hidden);
        toggle.setAttribute('aria-pressed', String(!panel.hidden));
        if (!panel.hidden && !capabilities) run(refresh);
        else if (!panel.hidden) refreshClock();
    });
    action('close').onclick = () => {
        panel.hidden = true; hideTooltip();
        toggle.classList.remove('active'); toggle.setAttribute('aria-pressed', 'false');
    };
    action('fold').onclick = () => {
        const sections = [...panel.querySelectorAll('details')];
        const open = !sections.some(item => item.open);
        sections.forEach(item => { item.open = open; });
    };
    action('refresh').onclick = () => run(async () => {
        if (suspended) {
            if (!window.confirm('Reload the server draft? Your unsaved copy is backed up in this browser and can be downloaded before reloading.')) return;
            // loadAssignment normally flushes edits first. A conflict requires an
            // explicit reload, retaining the browser recovery copy for review.
            saved = fingerprint(); suspended = false;
        }
        await save(); if (assignment) await loadAssignment(assignment.id); await refresh();
    });
    field('assignments').onclick = event => {
        const id = event.target.closest('[data-package-id]')?.dataset.packageId;
        if (id && !busy) run(() => loadAssignment(id));
    };
    field('tasks').onclick = event => {
        const id = event.target.closest('[data-task-id]')?.dataset.taskId;
        if (id && !busy) selectTask(id);
    };
    field('tasks').onchange = event => {
        const input = event.target.closest('[data-response-task]');
        if (input && !busy && !locked()) run(() => updateTask(input.dataset.responseTask,input.dataset.response,input.checked));
    };
    field('package-search').oninput = () => {
        packageSearch = field('package-search').value.trim();
        ++packageRequest;
        clearTimeout(packageTimer); packageTimer = setTimeout(()=>run(()=>loadPackages()),250);
    };
    panel.querySelector('.fa-package-filters').onclick = event => {
        const button = event.target.closest('[data-filter]'); if (!button) return;
        packageFilter = button.dataset.filter;
        for (const item of panel.querySelectorAll('[data-filter]')) item.setAttribute('aria-pressed',String(item === button));
        clearTimeout(packageTimer); run(()=>loadPackages());
    };
    action('more-packages').onclick = () => run(()=>loadPackages(true));
    function adoptValidation(result,checkedFingerprint) {
        validationReport = checkedFingerprint === fingerprint() ? result.validation || null : null;
        validationFingerprint = validationReport ? checkedFingerprint : null;
        renderValidation(); renderProgress();
    }
    function renderValidation() {
        const report = validationReport;
        const errors = report?.issues?.filter(issue=>issue.severity==='error') || [];
        field('validation-count').textContent = !report ? 'Not checked' : errors.length ? `${errors.length} errors` : report.complete ? 'Passed' : 'Incomplete';
        field('validation-summary').textContent = !report ? 'Changes need validation. Save the draft or check the package.'
            : errors.length ? 'Hover or focus a red task for its errors. The draft is still saved.'
            : report.complete ? 'Forecast validity checks passed. This is not verification against observations.' : 'No errors found so far. Complete the remaining tasks to finish validation.';
        field('validation-scope').textContent = !report ? '' : report.eventSpacesChecked?.length
            ? `Declared event spaces: ${report.eventSpacesChecked.join(', ')}`
            : 'No joint/conditional event-space relationships declared. Those relationships were not assessed.';

    }
    async function checkValidity() {
        await save(false);
        const checked = fingerprint();
        const result = await request(path('/validate'),{method:'POST',body:{expectedRevision:revision}});
        if (checked !== fingerprint() || result.revision !== revision) throw new Error('The forecast changed during validation. Check it again.');
        adoptValidation(result,checked);
    }
    action('validate').onclick = () => run(async()=>{
        if(busy || !assignment) return;
        setBusy(true);
        try { await checkValidity(); section('tools').open=true; } finally { setBusy(false); }
    });
    action('region').onclick = () => showRegion(true);
    action('save').onclick = () => run(save);
    async function updateTask(taskId,kind,checked) {
        capture();
        const task = assignment.tasks.find(item=>item.id === taskId);
        let response = responses[taskId] || {status:'draft',notes:'',workspace:{},collection:{type:'FeatureCollection',features:[]}};
        if (taskId === activeTask.id) response = {...response,workspace:editor.getWorkspace(),collection:editor.getCollection()};
        if (!checked) response = {...response,status:'draft'};
        else if (kind === 'none') {
            if ((response.collection?.features.length || response.workspace?.drawing?.active)
                && !window.confirm(`Clear drawings for ${task.label} and record no forecast area / event?`)) { renderProgress(); return; }
            response = {...response,status:'none',workspace:{},collection:{type:'FeatureCollection',features:[]}};
            if (taskId === activeTask.id) {
                editor.setWorkspace({},taskEditor(assignment,task));
                lastWorkspace = JSON.stringify(editor.getWorkspace());
        workspaceCapture.reset();
                response.workspace = editor.getWorkspace(); response.collection = editor.getCollection();
            }
        } else {
            if (response.workspace?.drawing?.active) throw new Error(`Finish or cancel the unfinished drawing for ${task.label} first.`);
            if (!response.collection?.features.length && !response.notes?.trim()) throw new Error(`Draw a forecast for ${task.label}, or check None to record no area / event.`);
            response = {...response,status:'complete'};
        }
        responses[taskId] = response; changed(); await save();
    }
    action('back').onclick = () => run(async () => {
        if (busy) return;
        setBusy(true);
        try {
            if (!locked()) await save();
            else if (fingerprint() !== saved || JSON.stringify(editor.getWorkspace()) !== lastWorkspace) action('backup').onclick();
            clearTimeout(saveTimer); hideTooltip();
            if (assignment) editor.setWorkspace(freeWorkspace || {});
            assignment = activeTask = null; validationReport = null;
            field('work').hidden = field('footer').hidden = true;
            section('packages').hidden = false; action('back').hidden = true;
            field('deadline-due').textContent = ''; markSelectedPackage(null); renderDeadline(); showRegion();
            message(''); await loadPackages();
        } finally { setBusy(false); }
    });
    action('backup').onclick = () => {
        capture(true);
        saveDownload(new Blob([JSON.stringify({formatVersion:1,assignmentId:assignment.id,userId:capabilities.userId,revision,responses},null,2)],{type:'application/json'}),`draft-${assignment.id}.json`);
    };
    action('delete-draft').onclick = () => run(async () => {
        if (busy || !assignment) return;
        if (!window.confirm('Delete your draft and clear its browser recovery copy, including unsaved edits? Submitted forecast revisions will be kept.')) return;
        capture(); clearTimeout(saveTimer); setBusy(true);
        try {
            if (saving) await saving;
            const result = await request(path('/draft'),{method:'DELETE',body:{expectedRevision:revision}});
            responses = {}; revision = 0; saved = fingerprint(); suspended = false; pendingKey = null;
            validationReport = null; renderValidation();
            let browserCopyCleared = true;
            try { localStorage.removeItem(recoveryKey()); } catch { browserCopyCleared = false; }
            activeTask = null;
            showRetention(result); selectTask(assignment.tasks[0].id);
            field('saved').textContent = 'Draft deleted';
            message(browserCopyCleared ? 'Draft and browser recovery copy deleted. Submitted forecasts are kept.'
                : 'Server draft deleted. Browser storage could not be cleared. Submitted forecasts are kept.');
        } finally { setBusy(false); }
    });
    action('submit').onclick = () => run(async () => {
        if (busy) return;
        setBusy(true);
        try {
            if (deadlineState(assignment,forecastNow()).blocksSubmission) throw new Error('This forecast package is closed to submissions.');
            await save();
            const progress = completion(assignment,responses);
            if (progress.completed !== progress.total) throw new Error('Complete each required task or explicitly mark it empty before submitting.');
            await checkValidity();
            if (!validationReport?.valid || !validationReport?.complete) {
                section('tools').open = true;
                throw new Error('Forecast validity checks have unresolved issues. Open Forecast tools to review them.');
            }
            pendingKey ||= crypto.randomUUID();
            const receipt = await request(path('/submissions'), {method:'POST',body:{expectedRevision:revision,submissionKey:pendingKey}});
            field('receipt').textContent = `Submitted revision ${receipt.revision} · ${receipt.submitted_at}${receipt.late ? ' · late' : ''} · Receipt ${receipt.id}`;
            pendingKey = null;
            section('history').hidden = false;
            message('Forecast revision submitted. You can download it below or edit the draft for a later revision.');
            await receipts();
        } finally { setBusy(false); }
    });
    action('receipt').onclick = () => run(async () => {
        const id = ownSubmissions[0]?.id;
        if (!id) throw new Error('No submitted revision selected.');
        saveDownload(await request(`/submissions/${id}`,{download:true}),`forecast-${id}.json`);
    });
    action('history').onclick = () => {
        field('submissions').hidden = !field('submissions').hidden;
        action('history').setAttribute('aria-expanded',String(!field('submissions').hidden));
    };
    action('collection').onclick = () => run(async () => saveDownload(await request(path('/collection'),{download:true}),`forecasts-${assignment.id}.json`));
    setInterval(() => {
        renderDeadline(); if (assignment && !busy) capture();
        if (!section('packages').hidden && packageItems.some(item=>{
            const card=field('assignments').querySelector(`[data-package-id="${CSS.escape(item.id)}"]`);
            return card && card.dataset.closed !== String(packageCard(item,forecastNow()).closed);
        })) renderPackages();
    }, 1000);
    let clockRefresh = null;
    function refreshClock() {
        renderDeadline();
        if (!assignment || panel.hidden || document.visibilityState !== 'visible' || clockRefresh) return;
        clockRefresh = request('/capabilities').then(renderDeadline).catch(error => message(error.message))
            .finally(() => { clockRefresh = null; });
    }
    document.addEventListener('visibilitychange',refreshClock);
    window.addEventListener('pageshow',refreshClock);
    window.addEventListener('beforeunload', event => {
        capture(true);
        if (assignment && fingerprint() !== saved) { event.preventDefault(); event.returnValue = ''; }
    });
}
