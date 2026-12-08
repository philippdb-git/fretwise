// Streak and minutes-played tests: node test/progress.test.js
//
// Dates are local, so the tests run once per time zone below (the script starts itself again
// with TZ set): ones with clock changes on different dates (Europe, North America, Lord Howe
// Island with a 30-minute change, Chile, which changes at midnight) and UTC.
const { execFileSync } = require('child_process');

const ZONES = ['UTC', 'Europe/Berlin', 'America/New_York', 'Australia/Lord_Howe', 'America/Santiago'];

if (!process.env.FRETWISE_TZ_RUN) {
  let failed = false;
  for (const zone of ZONES) {
    try {
      const out = execFileSync(process.execPath, [__filename], {
        env: { ...process.env, TZ: zone, FRETWISE_TZ_RUN: '1' },
        encoding: 'utf8',
      });
      process.stdout.write(out);
    } catch (err) {
      failed = true;
      process.stdout.write(err.stdout || '');
    }
  }
  console.log(failed ? '\nSOME TIME ZONES FAILED' : '\nall time zones passed');
  process.exit(failed ? 1 : 0);
}

const Music = require('../music.js');
let fail = 0;
const zone = process.env.TZ;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    fail++;
    console.log(`FAIL [${zone}] ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

// ---- dayString and shiftDay
check('dayString pads month and day', Music.dayString(new Date(2026, 0, 5, 9)), '2026-01-05');
check('next day after a month end', Music.shiftDay('2026-01-31', 1), '2026-02-01');
check('day before 1 March', Music.shiftDay('2026-03-01', -1), '2026-02-28');
check('day before 1 March in a leap year', Music.shiftDay('2028-03-01', -1), '2028-02-29');
check('next day after New Year\'s Eve', Music.shiftDay('2026-12-31', 1), '2027-01-01');
check('day before New Year\'s Day', Music.shiftDay('2027-01-01', -1), '2026-12-31');
check('a week back across a month end', Music.shiftDay('2026-03-03', -7), '2026-02-24');

// Every day of 2026–2028 (all clock changes of those years, in this zone): stepping one day
// forward gives a new date, and stepping back returns to the same date.
{
  let day = '2026-01-01', count = 0, broken = null;
  while (day < '2029-01-01' && count < 2000) { // the limit stops a broken shiftDay looping forever
    const next = Music.shiftDay(day, 1);
    if (!(next > day) || Music.shiftDay(next, -1) !== day) {
      broken = `${day} -> ${next}`;
      break;
    }
    day = next;
    count++;
  }
  check('every day of 2026–2028 steps cleanly', broken, null);
  check('2026–2028 have 365 + 365 + 366 days', count, 1096);
}

// ---- currentStreak
const T = '2026-06-15';
const back = n => Music.shiftDay(T, -n);
check('no practice: no streak', Music.currentStreak([], T), 0);
check('only today', Music.currentStreak([T], T), 1);
check('today and the two days before', Music.currentStreak([back(2), back(1), T], T), 3);
check('not yet today: the streak up to yesterday still counts', Music.currentStreak([back(2), back(1)], T), 2);
check('missed yesterday: streak lost', Music.currentStreak([back(3), back(2)], T), 0);
check('a gap ends the streak', Music.currentStreak([back(5), back(4), back(2), back(1), T], T), 3);
check('the same day saved twice counts once', Music.currentStreak([back(1), back(1), T, T], T), 2);
check('order of the days does not matter', Music.currentStreak([T, back(2), back(1)], T), 3);
check('across New Year', Music.currentStreak(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'], '2027-01-02'), 4);
check('across the end of February', Music.currentStreak(['2028-02-28', '2028-02-29', '2028-03-01'], '2028-03-01'), 3);
check('across the European spring clock change', Music.currentStreak(['2026-03-28', '2026-03-29', '2026-03-30'], '2026-03-30'), 3);
check('across the European autumn clock change', Music.currentStreak(['2026-10-24', '2026-10-25', '2026-10-26'], '2026-10-26'), 3);
check('across the US spring clock change', Music.currentStreak(['2026-03-07', '2026-03-08', '2026-03-09'], '2026-03-09'), 3);
check('across the US autumn clock change', Music.currentStreak(['2026-10-31', '2026-11-01', '2026-11-02'], '2026-11-02'), 3);
{
  // A whole year every day.
  const days = [];
  for (let d = '2026-01-01'; d <= '2026-12-31' && days.length < 400; d = Music.shiftDay(d, 1)) days.push(d);
  check('every day of 2026', Music.currentStreak(days, '2026-12-31'), 365);
}

// ---- bestStreak
check('no practice: best streak 0', Music.bestStreak([]), 0);
check('one day', Music.bestStreak([T]), 1);
check('longest of two runs', Music.bestStreak([back(10), back(9), back(8), back(5), back(4), back(3), back(2), back(1)]), 5);
check('longest run first', Music.bestStreak([back(10), back(9), back(8), back(7), back(1)]), 4);
check('unsorted, with a day twice', Music.bestStreak([back(1), back(3), back(2), back(2)]), 3);
check('across a month end', Music.bestStreak(['2026-04-29', '2026-04-30', '2026-05-01']), 3);
check('across New Year', Music.bestStreak(['2026-12-31', '2027-01-01']), 2);
check('same day of different months is no run', Music.bestStreak(['2026-04-15', '2026-05-15']), 1);

// ---- countPlayedMinute
{
  const at = (h, m, s = 0, day = 15, month = 5) => new Date(2026, month, day, h, m, s);
  const first = Music.countPlayedMinute({}, 0, at(18, 0, 10));
  check('first minute counts', first && [first.day, first.minutes, first.goalReached], ['2026-06-15', 1, false]);
  check('same minute again: not counted', Music.countPlayedMinute({ '2026-06-15': 1 }, first.lastMinute, at(18, 0, 50)), null);
  const second = Music.countPlayedMinute({ '2026-06-15': 1 }, first.lastMinute, at(18, 1, 0));
  check('next minute counts', second && second.minutes, 2);
  const ninth = Music.countPlayedMinute({ '2026-06-15': 9 }, 0, at(19, 0));
  check(`minute ${Music.DAILY_GOAL_MINUTES} reaches the goal`, ninth && [ninth.minutes, ninth.goalReached], [10, true]);
  const tenth = Music.countPlayedMinute({ '2026-06-15': 10 }, 0, at(19, 1));
  check('the minute after the goal does not reach it again', tenth && [tenth.minutes, tenth.goalReached], [11, false]);
  const lateNight = Music.countPlayedMinute({}, 0, at(23, 59, 30));
  const pastMidnight = Music.countPlayedMinute({ '2026-06-15': 1 }, lateNight.lastMinute, at(0, 0, 10, 16));
  check('playing past midnight counts for the new day', pastMidnight && [pastMidnight.day, pastMidnight.minutes], ['2026-06-16', 1]);
  check('the daily goal is 10 minutes', Music.DAILY_GOAL_MINUTES, 10);
}

console.log(`${fail ? 'FAIL' : 'ok  '} ${zone}: ${fail ? fail + ' failures' : 'all passed'}`);
process.exit(fail ? 1 : 0);
