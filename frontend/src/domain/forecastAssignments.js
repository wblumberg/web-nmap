const colors = ['#60a5fa','#34d399','#fbbf24','#fb923c','#f87171','#c084fc'];
const hexColor = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value || '') ? value : fallback;

export function taskTitle(assignment, task) {
    const region = assignment.definition.regions.find(item => item.id === task.regionId);
    const product = assignment.definition.products.find(item => item.id === task.productId);
    const operators = {greater_than_or_equal:'≥',greater_than:'>',less_than_or_equal:'≤',less_than:'<',equal:'='};
    const operator = operators[product?.event?.comparison] || 'threshold';
    const threshold = task.eventThreshold == null ? '' : ` ${operator} ${task.eventThreshold} ${task.eventThresholdUnit || ''}`;
    const layer = task.verticalLayer ? ` · ${task.verticalLayer.label || task.verticalLayer.id}` : '';
    return `${task.label}${threshold} · ${region?.label || task.regionId} · ${task.timeWindowId}${layer}`;
}

export function taskEditor(assignment, task) {
    const product = assignment.definition.products.find(item => item.id === task.productId);
    const forecast = product.forecast || {};
    let levels = [{id:'area',label:'Forecast area',value:null,color:'#60a5fa'}];
    if (task.kind === 'probability_area') {
        levels = forecast.probabilityLevels.map((value, index) => ({
            id:`probability-${value}`,label:`${Number((value*100).toFixed(5))}%`,value:value*100,
            color:hexColor(product.presentation?.colors?.[index], colors[Math.min(index, colors.length-1)]),
        }));
    } else if (task.kind === 'category_area') {
        levels = forecast.categories.map((item,index) => ({...item,
            value:item.value ?? item.id, label:item.label || item.id,
            color:hexColor(item.color, colors[index % colors.length]),
        }));
    }
    const frontTypes = new Set(['cold','warm','stationary','occluded','dryline','squall','trough','streamline','ridge','isochrone','vector','itcz']);
    const frontType = product.presentation?.frontType || 'isochrone';
    return {
        suite:{id:`assignment-${task.id}`,version:assignment.definition.definitionVersion,label:assignment.title,
            products:[{id:product.id,label:product.label || product.id,levels,rules:{},
                valueType:task.kind === 'probability_area' ? 'probability' : 'category',
                units:task.kind === 'probability_area' ? '%' : null}]},
        task, tool:['timed_line','line_analysis'].includes(task.kind)
            ? `front-${frontTypes.has(frontType) ? frontType : 'isochrone'}`
            : task.kind === 'discussion' ? null : 'contour',
    };
}

export function completion(assignment, responses) {
    const required = assignment.tasks.filter(task => task.required);
    return {total:required.length, completed:required.filter(task => taskStatus(task,responses[task.id]).key === 'complete').length};
}

export function packageReadiness(assignment, responses, report) {
    if (!assignment) return {ready:false,reason:'Choose a forecast package.'};
    const progress = completion(assignment,responses);
    if (progress.completed !== progress.total) return {ready:false,reason:'Complete every required task or mark None.'};
    if (!report) return {ready:false,reason:'Save or check the current draft for validity.'};
    if (report.valid !== true) return {ready:false,reason:'Resolve forecast validity errors in Forecast tools.'};
    if (report.complete !== true) return {ready:false,reason:'Finish the pending validity checks in Forecast tools.'};
    return {ready:true,reason:'Ready to submit.'};
}

export function taskStatus(task, response, validation=null) {
    if (validation?.tasks?.[task?.id]?.status === 'invalid') return {key:'attention',label:'Invalid forecast'};
    if (!response) return {key:'unstarted',label:'Not started'};
    const finished = ['complete','none'].includes(response.status);
    const features = response.collection?.features || [];
    const problem = finished && (response.workspace?.drawing?.active ||
        (response.status === 'none' && features.length > 0) ||
        (response.status === 'complete' && !features.length && !response.notes?.trim()));
    if (problem) return {key:'attention',label:'Needs attention'};
    if (finished) return {key:'complete',label:response.status === 'none' ? 'No area / event · Unverified' : 'Complete · Unverified'};
    return {key:'draft',label:'In progress'};
}

export function taskContext(assignment,task) {
    const region = assignment.definition.regions.find(item=>item.id === task.regionId);
    const window = assignment.definition.timeWindows.find(item=>item.id === task.timeWindowId);
    const format = value => new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric',
        year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value))+' UTC';
    return {region:region?.label || task.regionId, period:window?.label || task.timeWindowId,
        start:format(task.validStart),end:format(task.validEnd),instant:task.validStart === task.validEnd,
        support:assignment.definition.products.find(p=>p.id===task.productId)?.event?.spatialSupport};
}

export function deadlineState(assignment, now = Date.now()) {
    if (!assignment) return {state:'idle',label:'Choose a forecast package',display:'—',blocksSubmission:false};
    if (assignment.active === false) return {state:'closed',label:'Package removed or replaced',display:'Closed',blocksSubmission:true};
    if (!assignment.deadline) return {state:'open',label:'No submission deadline',display:'Open',blocksSubmission:false};
    const remaining = Date.parse(assignment.deadline) - now;
    if (!Number.isFinite(remaining)) return {state:'closed',label:'Deadline unavailable · refresh package',display:'—',blocksSubmission:true};
    const elapsed = remaining <= 0;
    const total = Math.ceil(Math.abs(remaining)/1000);
    const days = Math.floor(total/86400);
    const hours = Math.floor(total%86400/3600);
    const minutes = Math.floor(total%3600/60);
    const seconds = total%60;
    const duration = `${days ? `${days}d ` : ''}${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}:${String(seconds).padStart(2,'0')}`;
    if (elapsed && assignment.lateSubmissionPolicy === 'reject') {
        return {state:'closed',label:'Deadline passed · submissions closed',display:'Closed',blocksSubmission:true};
    }
    if (elapsed) return {state:'overdue',label:'Deadline passed · late submissions allowed',display:`${duration} overdue`,blocksSubmission:false};
    return {state:remaining <= 300000 ? 'urgent' : remaining <= 3600000 ? 'soon' : 'open',
        label:'Time left to submit',display:duration,blocksSubmission:false};
}

const compactUTC = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',year:'numeric',month:'short',day:'numeric',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export function packageCard(item, now = Date.now()) {
    const format = value => value && Number.isFinite(Date.parse(value)) ? `${compactUTC.format(new Date(value))} UTC` : 'Not specified';
    const closed = item.active === false || (item.late_submission_policy === 'reject' && item.deadline && Date.parse(item.deadline)<=now);
    const late = !closed && item.deadline && Date.parse(item.deadline)<=now;
    const labels = (item.regions || []).map(region=>region.label || region.id);
    const submitted = Number(item.submission_count)>0;
    const edited = item.has_draft && (!submitted || Date.parse(item.draft_updated_at)>Date.parse(item.last_submitted_at));
    const stage = edited ? 'draft' : submitted ? 'submitted' : item.has_draft ? 'draft' : 'unstarted';
    return {title:item.title,closed:Boolean(closed),stage,
        stageLabel:stage==='draft' ? submitted ? 'Draft · previously submitted' : 'Draft' : stage==='submitted' ? 'Submitted' : 'Not started',
        due:item.deadline ? `${item.active === false ? 'Retired · due' : closed ? 'Closed' : late ? 'Overdue' : 'Due'} ${format(item.deadline)}`
            : item.active === false ? 'Retired · No deadline' : 'No deadline',
        valid:item.valid_start ? `${format(item.valid_start)} → ${format(item.valid_end)}` : 'Valid period not specified',
        regions:labels.length > 1 ? `${labels[0]} +${labels.length-1} more` : labels[0] || 'Region not specified',
        regionTitle:labels.join(', '),count:`${item.task_count} tasks`};
}

export function taskIssues(report,taskId) {
    return (report?.issues || []).filter(issue=>!issue.taskIds?.length || issue.taskIds.includes(taskId));
}

export function taskCardText(assignment,task) {
    const full = taskTitle(assignment,task);
    const region = assignment.definition.regions.find(item=>item.id === task.regionId);
    const period = assignment.definition.timeWindows.find(item=>item.id === task.timeWindowId);
    return {title:full.split(' · ')[0],
        detail:[region?.label || task.regionId,task.verticalLayer?.label || task.verticalLayer?.id].filter(Boolean).join(' · '),full,
        period:period?.label || task.timeWindowId};
}

const timelineUTC = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC',day:'2-digit',month:'short',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const timelineLabel = time => `${timelineUTC.format(new Date(time)).replace(',', '')}Z`;
const validInterval = task => {
    const start = Date.parse(task.validStart), end = Date.parse(task.validEnd);
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? {start,end} : null;
};

// Every task uses the same elapsed-time axis, including gaps and instant tasks.
export function packageTimeline(assignment) {
    const intervals = (assignment?.tasks || []).map(validInterval).filter(Boolean);
    if (!intervals.length) return null;
    const start = Math.min(...intervals.map(item=>item.start));
    const end = Math.max(...intervals.map(item=>item.end));
    return {start,end,ticks:(start === end ? [start] : [start,(start+end)/2,end]).map(time=>({time,label:timelineLabel(time)}))};
}

export function taskTimeline(task, range) {
    const interval = validInterval(task);
    if (!interval || !range) return null;
    const {start,end} = interval, span = range.end-range.start;
    const clamp = value => Math.max(0,Math.min(100,value));
    const hours = (end-start)/3600000;
    const duration = hours < 1 ? `${Number((hours*60).toFixed(1))}m` : `${Number(hours.toFixed(1))}h`;
    return {left:span ? clamp((start-range.start)/span*100) : 50,
        width:span ? clamp((end-start)/span*100) : 0,instant:start===end,
        label:start === end ? timelineLabel(start) : `${timelineLabel(start)} → ${timelineLabel(end)} · ${duration}`,
        full:start === end ? `Valid at ${new Date(start).toISOString()}`
            : `Valid ${new Date(start).toISOString()} to ${new Date(end).toISOString()} (${duration})`};
}
