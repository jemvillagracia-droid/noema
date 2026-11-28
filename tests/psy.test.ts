import { analyze } from '../src/engine/psychometrics';
import { defaultSettings } from '../src/db';
const M = [[1,1,1,0,1],[1,1,0,0,1],[1,0,1,1,0],[0,1,0,0,0],[1,1,1,1,1],[0,0,0,0,1],[1,1,1,0,0],[0,0,1,0,0]];
const qs = M[0].map((_, j) => ({ id: 'q'+j, format: 'identification', points: 1, stem: 's', answer: 'a', level: 2, sources: [] })) as any[];
const exam = { questionIds: qs.map(q=>q.id), printOrder: {} } as any;
const atts = M.map((row, i) => ({ id: 'a'+i, examinee: 'E'+i, status: 'submitted', source: 'app', responses: {}, scores: Object.fromEntries(row.map((v,j)=>['q'+j,{score:v,max:1,correct:!!v}])) })) as any[];
const r = analyze(exam, qs, atts, defaultSettings());
console.log(JSON.stringify({kr20:r.test.kr20, alpha:r.test.alpha, sem:r.test.sem, p:r.items.map(i=>i.p), d:r.items.map(i=>i.d), g:r.test.groupSize}));
