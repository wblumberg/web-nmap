import { describe, expect, it, vi, afterEach } from 'vitest';
import { taskEditor, taskTitle, completion, taskStatus, taskContext, deadlineState, packageCard, taskCardText, packageTimeline, taskTimeline, packageReadiness, taskIssues } from '../domain/forecastAssignments.js';
import { forecastRequest } from '../services/forecastClient.js';

const assignment = {title:'Snow exercise',definition:{definitionVersion:2,
    regions:[{id:'east',label:'Eastern region'}], products:[{id:'snow',label:'Snowfall',kind:'probability_area',
        event:{comparison:'greater_than_or_equal'},forecast:{probabilityLevels:[0.1,0.3,0.6,0.9]}}]},tasks:[]};
const task = {id:'t1',productId:'snow',label:'Snowfall',kind:'probability_area',regionId:'east',timeWindowId:'day1',eventThreshold:6,eventThresholdUnit:'in',required:true};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Package submission readiness', () => {
    const pkg = {...assignment,tasks:[task,{...task,id:'optional',required:false}]};
    const finished = {t1:{status:'none'}};
    const passed = {valid:true,complete:true};
    it('requires completed required tasks even when a report claims a pass', () => {
        expect(packageReadiness(pkg,{},passed).ready).toBe(false);
        expect(packageReadiness(pkg,{t1:{status:'draft'}},passed).ready).toBe(false);
        expect(packageReadiness(pkg,finished,passed).ready).toBe(true);
    });
    it('requires an explicit current server pass and complete checks', () => {
        for (const report of [null,{}, {valid:true}, {valid:false,complete:true}, {valid:true,complete:false}]) {
            expect(packageReadiness(pkg,finished,report).ready).toBe(false);
        }
        expect(packageReadiness(null,finished,passed).ready).toBe(false);
    });
    it('blocks unfinished or contradictory completed responses', () => {
        expect(packageReadiness(pkg,{t1:{status:'none',collection:{features:[{}]}}},passed).ready).toBe(false);
        expect(packageReadiness(pkg,{t1:{status:'complete',workspace:{drawing:{active:true}}}},passed).ready).toBe(false);
    });
});

describe('Forecast deadline clock', () => {
    const due = Date.parse('2026-12-02T12:00:00Z');
    const pkg = {deadline:'2026-12-02T12:00:00Z',lateSubmissionPolicy:'reject'};
    it('counts days and hours without wrapping at midnight', () => {
        expect(deadlineState(pkg,due-((2*24+3)*3600+4*60+5)*1000)).toMatchObject({state:'open',display:'2d 03:04:05',blocksSubmission:false});
    });
    it('warns at one hour and five minutes', () => {
        expect(deadlineState(pkg,due-3600000).state).toBe('soon');
        expect(deadlineState(pkg,due-300000).state).toBe('urgent');
        expect(deadlineState(pkg,due-1).display).toBe('00:00:01');
    });
    it('closes at the deadline but permits explicitly late-accepting packages', () => {
        expect(deadlineState(pkg,due)).toMatchObject({state:'closed',blocksSubmission:true});
        expect(deadlineState({...pkg,lateSubmissionPolicy:'record'},due+65000)).toMatchObject({state:'overdue',display:'00:01:05 overdue',blocksSubmission:false});
    });
    it('handles missing deadlines, invalid times, and retired packages', () => {
        expect(deadlineState({},due)).toMatchObject({display:'Open',blocksSubmission:false});
        expect(deadlineState(null,due).state).toBe('idle');
        expect(deadlineState({...pkg,deadline:'invalid'},due).blocksSubmission).toBe(true);
        expect(deadlineState({...pkg,active:false},due-1000)).toMatchObject({display:'Closed',blocksSubmission:true});
    });
});

describe('Compact package and task cards', () => {
    const now = Date.parse('2026-12-02T12:00:00Z');
    const item = {title:'Daily SPC',deadline:'2026-12-02T11:00:00Z',late_submission_policy:'reject',active:true,
        valid_start:'2026-12-02T12:00:00Z',valid_end:'2026-12-03T12:00:00Z',regions:[{id:'east',label:'Eastern region'},{id:'west',label:'West'}],task_count:3};
    it('distinguishes due time, forecast validity, regions, and closed state', () => {
        const card = packageCard(item,now);
        expect(card.closed).toBe(true); expect(card.due).toContain('Closed');
        expect(card.due).toContain('2026'); expect(card.valid).toContain('12:00 UTC');
        expect(card.regions).toBe('Eastern region +1 more');
        expect(card.regionTitle).toBe('Eastern region, West');
        expect(packageCard({...item,late_submission_policy:'record'},now).due).toContain('Overdue');
        expect(packageCard({...item,deadline:null},now).due).toBe('No deadline');
    });
    it('keeps task thresholds and region short, with the period available for the timeline', () => {
        const text = taskCardText({...assignment,definition:{...assignment.definition,timeWindows:[{id:'day1',label:'Day 1'}]}},task);
        expect(text.title).toBe('Snowfall ≥ 6 in');
        expect(text.detail).toBe('Eastern region');
        expect(text.period).toBe('Day 1');
    });
    it('distinguishes untouched, draft, submitted, and post-submission edits independently of locking', () => {
        expect(packageCard(item,now).stage).toBe('unstarted');
        expect(packageCard({...item,has_draft:true},now).stage).toBe('draft');
        const submitted = {...item,has_draft:true,submission_count:2,last_submitted_at:'2026-12-02T11:00:00Z',draft_updated_at:'2026-12-02T10:00:00Z'};
        expect(packageCard(submitted,now)).toMatchObject({stage:'submitted',closed:true});
        expect(packageCard({...submitted,draft_updated_at:'2026-12-02T11:30:00Z'},now)).toMatchObject({stage:'draft',stageLabel:'Draft · previously submitted'});
        expect(packageCard({...submitted,has_draft:false},now).stage).toBe('submitted');
        expect(packageCard({...submitted,late_submission_policy:'record'},now).closed).toBe(false);
    });
    it('includes shared and package-wide validity errors in each affected task tooltip', () => {
        const shared={message:'Joint event is inconsistent',taskIds:['t1','t2']};
        const other={message:'Bad polygon',taskIds:['t3']};
        const global={message:'Validation limit reached',taskIds:[]};
        expect(taskIssues({issues:[shared,other,global]},'t1')).toEqual([shared,global]);
        expect(taskIssues(null,'t1')).toEqual([]);
    });
});

describe('Shared task validity timeline', () => {
    const interval = (start,end) => ({validStart:`2026-12-${start}`,validEnd:`2026-12-${end}`});
    it('positions overlapping periods, gaps, and midnight crossings on one axis', () => {
        const tasks = [interval('02T12:00:00Z','03T12:00:00Z'),interval('03T00:00:00Z','03T12:00:00Z'),interval('04T00:00:00Z','04T12:00:00Z')];
        const range = packageTimeline({tasks});
        expect(range.ticks).toHaveLength(3);
        expect(taskTimeline(tasks[0],range)).toMatchObject({left:0,width:50,instant:false});
        expect(taskTimeline(tasks[1],range)).toMatchObject({left:25,width:25});
        expect(taskTimeline(tasks[2],range)).toMatchObject({left:75,width:25});
        expect(taskTimeline(tasks[0],range).label).toContain('24h');
        expect(taskTimeline(tasks[0],range).full).toContain('2026-12-03T12:00:00.000Z');
    });
    it('shows instant tasks as markers including a package with only a single instant', () => {
        const instant = interval('02T18:00:00Z','02T18:00:00Z');
        const range = packageTimeline({tasks:[instant]});
        expect(range.ticks).toHaveLength(1);
        expect(taskTimeline(instant,range)).toMatchObject({left:50,width:0,instant:true});
        expect(taskTimeline(instant,range).label).toContain('18:00Z');
    });
    it('handles missing or malformed periods without invalid CSS coordinates', () => {
        expect(packageTimeline({tasks:[{},interval('03T12:00:00Z','02T12:00:00Z')]})).toBeNull();
        expect(taskTimeline({},null)).toBeNull();
        const task = interval('02T23:30:00Z','03T00:00:00Z');
        expect(taskTimeline(task,packageTimeline({tasks:[task]})).label).toContain('30m');
    });
});

describe('Assignment drawing context', () => {
    it('distinguishes completion, unfinished work, and invalid completion without claiming verification', () => {
        expect(taskStatus(task,null).key).toBe('unstarted');
        expect(taskStatus(task,{status:'draft'}).key).toBe('draft');
        expect(taskStatus(task,{status:'none'})).toEqual({key:'complete',label:'No area / event · Unverified'});
        expect(taskStatus(task,{status:'complete',notes:'Forecast discussion',verification:{status:'passed'}}).label).toBe('Complete · Unverified');
        expect(taskStatus(task,{status:'complete',workspace:{drawing:{active:true}}}).key).toBe('attention');
        expect(taskStatus(task,{status:'complete'}).key).toBe('attention');
        expect(taskStatus(task,{status:'none',collection:{features:[{}]}}).key).toBe('attention');
        expect(taskStatus(task,{status:'none'},{tasks:{t1:{status:'invalid'}}})).toEqual({key:'attention',label:'Invalid forecast'});
    });
    it('formats valid times in UTC with a named region and period', () => {
        const context = taskContext({...assignment,definition:{...assignment.definition,timeWindows:[{id:'day1',label:'Day 1'}]}},
            {...task,validStart:'2026-12-02T12:00:00Z',validEnd:'2026-12-03T12:00:00Z'});
        expect(context.region).toBe('Eastern region');
        expect(context.period).toBe('Day 1');
        expect(context.start).toContain('12:00 UTC');
        expect(context.instant).toBe(false);
    });
    it('keeps physical event thresholds separate from contour probabilities', () => {
        const context = taskEditor(assignment,task);
        expect(context.suite.products[0].levels.map(level=>level.value)).toEqual([10,30,60,90]);
        expect(context.tool).toBe('contour');
        expect(context.task.eventThreshold).toBe(6);
        expect(taskTitle(assignment,task)).toContain('≥ 6 in');
        expect(taskTitle(assignment,task)).toContain('Eastern region');
        expect(context.suite.products[0].rules).toEqual({});
    });
    it('selects line and discussion tools without enabling weather validation', () => {
        expect(taskEditor(assignment,{...task,kind:'timed_line'}).tool).toBe('front-isochrone');
        expect(taskEditor(assignment,{...task,kind:'discussion'}).tool).toBe(null);
    });
    it('counts explicit empty responses but excludes unfinished or optional tasks', () => {
        const tasks = [{id:'a',required:true},{id:'b',required:true},{id:'c',required:false}];
        expect(completion({tasks},{a:{status:'none'},b:{status:'draft'},c:{status:'complete'}})).toEqual({completed:1,total:2});
    });
    it('labels the declared threshold comparison without assuming an exceedance', () => {
        const lower = {...assignment,definition:{...assignment.definition,products:[{...assignment.definition.products[0],event:{comparison:'less_than'}}]}};
        expect(taskTitle(lower,task)).toContain('< 6 in');
    });
});

describe('Forecast API client', () => {
    it('anchors deadline timing to the API Date header despite a wrong workstation clock', async () => {
        vi.resetModules();
        const clockClient = await import('../services/forecastClient.js');
        const serverDate = Date.parse('2026-12-02T11:00:00Z');
        vi.spyOn(Date,'now').mockReturnValue(serverDate+86400000);
        const elapsed = vi.spyOn(performance,'now').mockReturnValue(100);
        vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,status:200,headers:new Headers({Date:new Date(serverDate).toUTCString()}),json:async()=>({})})));
        await clockClient.forecastRequest('/capabilities');
        elapsed.mockReturnValue(2100);
        expect(clockClient.forecastNow()).toBe(serverDate+2000);
    });
    it('uses the authenticated same-origin API and disables caching', async () => {
        const fetch = vi.fn(async()=>({ok:true,status:200,json:async()=>({revision:2})}));
        vi.stubGlobal('fetch',fetch);
        expect(await forecastRequest('/assignments/a/draft',{method:'PUT',body:{expectedRevision:1}})).toEqual({revision:2});
        expect(fetch).toHaveBeenCalledWith('/api/v1/forecasts/assignments/a/draft',expect.objectContaining({method:'PUT',cache:'no-store',credentials:'same-origin',body:'{"expectedRevision":1}'}));
    });
    it('preserves conflicts and server collection errors for recovery', async () => {
        vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,status:409,json:async()=>({detail:'Changed in another tab'})})));
        await expect(forecastRequest('/draft')).rejects.toMatchObject({status:409,message:'Changed in another tab'});
        vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,status:422,json:async()=>({detail:{message:'Complete required tasks',taskIds:['a']}})})));
        await expect(forecastRequest('/draft')).rejects.toThrow('Complete required tasks');
        const validation = {valid:false,issues:[{code:'probability-nesting'}]};
        vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,status:422,json:async()=>({detail:{message:'Invalid forecast',validation}})})));
        await expect(forecastRequest('/submissions')).rejects.toMatchObject({validation});
    });
    it('does not accept a sign-in redirect as a saved draft', async () => {
        vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,status:200,redirected:true})));
        await expect(forecastRequest('/draft')).rejects.toThrow('sign in');
    });
});
