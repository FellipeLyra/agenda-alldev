import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCivilMinute, shiftCivilDay, minutesAvailable } from '../public/calendar-core.js';

test('datas civis rejeitam normalização implícita do calendário',()=>{
  assert.equal(isCivilMinute('2028-02-29T12:30'),true);
  for (const invalid of ['2027-02-29T12:30','2028-02-29T24:00','2028-02-29T12:60','2028-02-29T12:30Z',null])
    assert.equal(isCivilMinute(invalid),false);
  assert.equal(shiftCivilDay('2028-12-31T18:30',1),'2029-01-01T18:30');
});

test('intervalos sobrepostos contam uma vez dentro da jornada',()=>{
  const spans=[{start:660,end:750},{start:465,end:540},{start:720,end:810},{start:1020,end:1200}];
  assert.equal(minutesAvailable(480,1080,spans),330);
  assert.equal(minutesAvailable(480,1080,[]),600);
  assert.equal(minutesAvailable(480,1080,[{start:0,end:1440}]),0);
  assert.equal(spans[0].start,660);
});
