(() => {
  "use strict";

  const LETTERS = "CDEFGAB";
  const SCALE = [0, 2, 4, 5, 7, 9, 11];
  const SATB = ["S", "A", "T", "B"];
  const STAFF_TOP = { treble: 5 * 7 + 3, bass: 3 * 7 + 5 };

  // A summed-area table keeps repeated staff and notehead measurements inexpensive.
  function readInk(canvas) {
    const { width, height } = canvas;
    const context = canvas.getContext("2d");
    const pixels = context.getImageData(0, 0, width, height).data;
    const ink = new Uint8Array(width * height);
    const stride = width + 1;
    const sums = new Uint32Array(stride * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const index = i * 4;
        ink[i] = 255 - Math.round((299 * pixels[index] + 587 * pixels[index + 1] + 114 * pixels[index + 2]) / 1000);
        row += ink[i];
        const target = (y + 1) * stride + x + 1;
        sums[target] = sums[target - stride] + row;
      }
    }
    return {
      width, height,
      at: (x, y) => ink[y * width + x],
      sum: (x0, y0, x1, y1) => sums[y1 * stride + x1] - sums[y0 * stride + x1]
        - sums[y1 * stride + x0] + sums[y0 * stride + x0]
    };
  }

  function peaks(values, minimum, distance) {
    const candidates = [];
    for (let index = 1; index < values.length - 1; index++) {
      if (values[index] < minimum || values[index] <= values[index - 1]) continue;
      let right = index;
      while (right + 1 < values.length && values[right + 1] === values[index]) right++;
      if (right + 1 < values.length && values[right] > values[right + 1]) {
        candidates.push(Math.floor((index + right) / 2));
      }
      index = right;
    }
    const chosen = [];
    for (const index of candidates.sort((a, b) => values[b] - values[a] || b - a)) {
      if (chosen.every(other => Math.abs(index - other) >= distance)) chosen.push(index);
    }
    return chosen.sort((a, b) => a - b);
  }

  function findStaves(ink) {
    const left = Math.floor(ink.width * .28);
    const right = Math.floor(ink.width * .92);
    const span = (right - left) * 255;
    const profile = Array.from({ length: ink.height }, (_, y) => ink.sum(left, y, right, y + 1) / span);
    const lines = peaks(profile, .42, 5);
    if (!lines.length || lines.length % 10) return null;
    const staves = [];
    for (let i = 0; i < lines.length; i += 5) {
      const staff = lines.slice(i, i + 5);
      const gaps = staff.slice(1).map((line, j) => line - staff[j]);
      const average = (staff[4] - staff[0]) / 4;
      if (average < 6 || average > 11 || Math.max(...gaps) - Math.min(...gaps) > 2) return null;
      staves.push(staff);
    }
    return staves;
  }

  function findBarlines(ink, upper, lower) {
    function verticalCoverage(x, staff) {
      let strokes = 0;
      const first = staff[0] + 1;
      const last = staff[4];
      for (let y = first; y < last; y++) {
        if (Math.max(ink.at(x - 1, y), ink.at(x, y), ink.at(x + 1, y)) > .37 * 255) strokes++;
      }
      return strokes / (last - first);
    }

    const centers = [];
    let first = null;
    for (let x = 1; x < ink.width; x++) {
      const strong = x < ink.width - 1
        && verticalCoverage(x, upper) > .92 && verticalCoverage(x, lower) > .92;
      if (strong) {
        first ??= x;
      } else if (first !== null) {
        const center = Math.round((first + x - 1) / 2);
        if (x - first <= 4 && center >= ink.width * .065 && center <= ink.width * .94) {
          if (centers.length && center - centers.at(-1) < 8) centers[centers.length - 1] = center;
          else centers.push(center);
        }
        first = null;
      }
    }
    return centers;
  }

  function staffAt(ink, lines, x) {
    const left = Math.max(0, x - 42);
    const right = Math.min(ink.width, x + 43);
    const ys = lines.map(line => {
      let best = line - 2;
      for (let y = line - 1; y <= line + 2; y++) {
        if (ink.sum(left, y, right, y + 1) > ink.sum(left, best, right, best + 1)) best = y;
      }
      return best;
    });
    const gap = (-2 * ys[0] - ys[1] + ys[3] + 2 * ys[4]) / 10;
    const top = ys.reduce((sum, y) => sum + y, 0) / 5 - 2 * gap;
    if (gap <= 0 || ys.some((y, i) => Math.abs(y - (top + gap * i)) > .9)) return null;
    return { top, gap };
  }

  function hasStem(ink, x0, x1, y0, y1) {
    if (x0 < 0 || x1 > ink.width || y0 < 0 || y1 > ink.height || x1 <= x0 || y1 <= y0) return false;
    for (let x = x0; x < x1; x++) {
      let filled = 0;
      for (let y = y0; y < y1; y++) {
        const left = Math.max(x0, x - 1);
        const right = Math.min(x1 - 1, x + 1);
        if (Math.max(ink.at(left, y), ink.at(x, y), ink.at(right, y)) > .37 * 255) filled++;
      }
      if (filled / (y1 - y0) >= .81) return true;
    }
    return false;
  }

  // Sample the local symbol at subpixel positions. The staff spacing sets the
  // scale, so neighboring heads can be tested independently even when their ink touches.
  function inspectHead(ink, x, y, gap, onLine) {
    const sample = (dx, dy) => {
      const px = x + dx * gap;
      const py = y + dy * gap;
      const left = Math.floor(px);
      const top = Math.floor(py);
      const fx = px - left;
      const fy = py - top;
      const a = ink.at(left, top) * (1 - fx) + ink.at(left + 1, top) * fx;
      const b = ink.at(left, top + 1) * (1 - fx) + ink.at(left + 1, top + 1) * fx;
      return (a * (1 - fy) + b * fy) / 255;
    };
    const core = (sample(-.2, -.16) + sample(.16, -.16)
      + sample(-.16, .16) + sample(.2, .16)) / 4;
    if (core >= .86) return { strength: core, hollow: false };

    // Check the oval on both sides of the head and inspect the white center
    // away from any staff or ledger line that crosses it.
    const rims = [
      Math.max(sample(-.24, -.36), sample(-.05, -.41), sample(.15, -.43)),
      Math.max(sample(.24, .36), sample(.05, .41), sample(-.15, .43)),
      Math.max(sample(-.49, .11), sample(-.46, .24)),
      Math.max(sample(.49, -.11), sample(.46, -.24))
    ];
    if (core <= (onLine ? .58 : .49) && Math.min(...rims) > .62) {
      return { strength: rims.reduce((sum, value) => sum + value, 0) / 4, hollow: true };
    }
    return null;
  }

  function hasLedgerLines(ink, x, staff, step) {
    if (step >= -8 && step <= 0) return true;
    const { top, gap } = staff;
    const edge = step > 0 ? 0 : -8;
    const direction = Math.sign(step - edge);
    for (let line = edge + direction * 2; direction * (step - line) >= 0; line += direction * 2) {
      const y = Math.round(top - line * gap / 2);
      if (y < 2 || y >= ink.height - 2) return false;
      const offset = Math.round(gap * .63);
      const near = Math.round(gap * .39);
      const reaches = side => [-1, 0, 1].some(dy => {
        const start = Math.min(x + side * offset, x + side * near);
        const end = Math.max(x + side * offset, x + side * near) + 1;
        return ink.sum(start, y + dy, end, y + dy + 1) >= (end - start) * 255 * .55;
      });
      if (!reaches(-1) || !reaches(1)) return false;
    }
    return true;
  }

  function traceStems(ink, x, y, gap) {
    const reach = Math.round(2.55 * gap);
    const near = Math.round(.45 * gap);
    const offset = Math.round(.98 * gap);
    const contact = Math.max(1, Math.round(.23 * gap));
    return {
      up: hasStem(ink, x + 2, x + offset + 1, y - reach, y - contact),
      down: hasStem(ink, x - offset, x - 1, y + contact, y + reach),
      // Require a short trace right at the head as well as a longer stroke.
      attachedUp: hasStem(ink, x + 2, x + offset + 1, y - near, y),
      attachedDown: hasStem(ink, x - offset, x - 1, y + 1, y + near + 1)
    };
  }

  function measureHeads(ink, staff, left, right) {
    const x0 = Math.max(12, left + 8);
    const x1 = Math.min(ink.width - 12, right - 8);
    const candidates = [];
    for (let x = x0; x < x1; x++) {
      const localStaff = staffAt(ink, staff, x);
      if (!localStaff) continue;
      const { top, gap } = localStaff;
      for (let step = -12; step <= 7; step++) {
        const y = Math.round(top - step * gap / 2);
        if (y < 5 || y >= ink.height - 5) continue;
        const shape = inspectHead(ink, x, y, gap, step % 2 === 0);
        if (!shape) continue;
        const stem = traceStems(ink, x, y, gap);
        const up = stem.up && stem.attachedUp;
        const down = stem.down && stem.attachedDown;
        if ((!up && !down) || !hasLedgerLines(ink, x, localStaff, step)) continue;
        candidates.push({ x, step, gap, up, down, ...shape });
      }
    }
    const distinct = [];
    for (const head of candidates.sort((a, b) => b.strength - a.strength)) {
      const duplicate = distinct.find(other => other.step === head.step
        && Math.abs(other.x - head.x) <= head.gap * .66);
      if (!duplicate) distinct.push(head);
      else if (Math.abs(duplicate.x - head.x) <= head.gap * .3 && duplicate.hollow === head.hollow) {
        duplicate.up ||= head.up;
        duplicate.down ||= head.down;
      }
    }
    return distinct.sort((a, b) => a.x - b.x);
  }

  function groupHeads(heads) {
    const groups = [];
    for (const head of heads) {
      const last = groups.at(-1);
      if (last && head.x - last[0].x <= head.gap * 1.1) last.push(head);
      else groups.push([head]);
    }
    return groups.map(group => {
      const up = group.filter(head => head.up);
      const down = group.filter(head => head.down);
      return {
        x: group.reduce((sum, head) => sum + head.x, 0) / group.length,
        heads: [up.length === 1 ? up[0] : null, down.length === 1 ? down[0] : null]
      };
    });
  }

  // The filled-head detector supplies a second reading for clearly separated
  // notes. It also retains the existing verifier's coverage on clean scans.
  function measureSolidHeads(ink, staff, left, right) {
    const x0 = Math.max(4, left + 8);
    const x1 = Math.min(ink.width - 4, right - 8);
    const y0 = Math.max(3, staff[0] - 31);
    const y1 = Math.min(ink.height - 3, staff[4] + 15);
    if (x1 <= x0 || y1 <= y0) return [];
    const width = x1 - x0;
    const height = y1 - y0;
    const response = new Float64Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        response[y * width + x] = ink.sum(x0 + x - 3, y0 + y - 2, x0 + x + 4, y0 + y + 3);
      }
    }

    function isPeak(x, y, value) {
      for (let yy = Math.max(0, y - 2); yy < Math.min(height, y + 3); yy++) {
        for (let xx = Math.max(0, x - 3); xx < Math.min(width, x + 4); xx++) {
          if (response[yy * width + xx] > value) return false;
        }
      }
      return true;
    }

    const candidates = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const strength = response[y * width + x];
        if (strength <= 35 * 255 * .8 || !isPeak(x, y, strength)) continue;
        const px = x + x0;
        const py = y + y0;
        const localStaff = staffAt(ink, staff, px);
        if (!localStaff) continue;
        const { top, gap } = localStaff;
        const position = (top - py) / (gap / 2);
        const step = Math.round(position);
        if (Math.abs(step - position) > .38) continue;
        const reach = Math.round(2.55 * gap);
        const near = Math.round(.43 * gap);
        const offset = Math.round(.98 * gap);
        const up = hasStem(ink, px + 2, px + offset + 1, py - reach, py - near);
        const down = hasStem(ink, px - offset, px - 1, py + near, py + reach);
        if (up || down) candidates.push({ x: px, y: py, step, up, down, strength });
      }
    }
    const distinct = [];
    for (const head of candidates.sort((a, b) => b.strength - a.strength)) {
      if (!distinct.some(other => Math.abs(head.x - other.x) <= 4 && Math.abs(head.y - other.y) <= 3)) {
        distinct.push(head);
      }
    }
    return distinct.sort((a, b) => a.x - b.x || a.y - b.y);
  }

  function pairSolidHeads(heads) {
    const groups = [];
    for (const head of heads) {
      const last = groups.at(-1);
      if (last && head.x - last[0].x <= 8) last.push(head);
      else groups.push([head]);
    }
    return groups.map(group => {
      const pairs = [];
      for (const upper of group) {
        for (const lower of group) {
          if (upper.up && lower.down && upper.step - lower.step >= 2) pairs.push([upper, lower]);
        }
      }
      return {
        x: group.reduce((sum, head) => sum + head.x, 0) / group.length,
        pair: pairs.length === 1 ? pairs[0] : null
      };
    });
  }

  function findEvidence(ink, measureCount) {
    const staves = findStaves(ink);
    if (!staves) return null;
    const systems = [];
    let foundMeasures = 0;
    for (let i = 0; i < staves.length; i += 2) {
      const [upper, lower] = staves.slice(i, i + 2);
      const bars = findBarlines(ink, upper, lower);
      if (bars.length < 2) return null;
      systems.push({ upper, lower, bars });
      foundMeasures += bars.length - 1;
    }
    if (foundMeasures !== measureCount) return null;

    return systems.map(({ upper, lower, bars }) => bars.slice(1).map((right, index) => {
      // On each system, leave room for the printed clef and signatures.
      const left = bars[index] + (index === 0 ? 7 * Math.round((lower[4] - lower[0]) / 4) : 0);
      return [upper, lower].map(staff => ({
        columns: groupHeads(measureHeads(ink, staff, left, right)),
        solidPairs: pairSolidHeads(measureSolidHeads(ink, staff, left, right))
      }));
    }));
  }

  function soundingOnsets(notes) {
    let onset = 0;
    const events = [];
    for (const note of notes) {
      if (note.pitch) events.push({ onset, note });
      onset += note.quarters;
    }
    return events;
  }

  function followsOnsets(columns, events) {
    if (events.length < 2 || columns.length !== events.length) return false;
    const width = columns.at(-1).x - columns[0].x;
    const duration = events.at(-1).onset - events[0].onset;
    return width > 0 && duration > 0 && columns.every(({ x }, index) =>
      Math.abs((x - columns[0].x) / width - (events[index].onset - events[0].onset) / duration) < .23);
  }

  function alignVoice(columns, events, track) {
    if (!followsOnsets(columns, events)) return [];
    return columns.flatMap(({ heads }, index) => {
      const head = heads[track];
      const other = heads[1 - track];
      // A neighboring head can attach to the same stem trace in a tight
      // cluster. Keep shared or crossed pitches unless they can be resolved.
      if (head && other && (head === other || heads[0].step < heads[1].step)) return [];
      const { note } = events[index];
      if (!head || note.chord?.length || (note.duration === 2) !== head.hollow || note.duration >= 4) return [];
      return [{ note, head }];
    });
  }

  function staffPosition(note, tonic) {
    return 7 * (4 + note.octave) + tonic + note.pitch - 1;
  }

  function proposedPitch(note, position, tonic, semitone) {
    const old = staffPosition(note, tonic);
    if (position === old || note.accidental) return null;
    const letter = ((position % 7) + 7) % 7;
    if (((old % 7) + 7) % 7 === letter && Math.abs(old - position) !== 7) return null;

    const relative = position - (4 * 7 + tonic);
    const octave = Math.floor(relative / 7);
    const degree = relative - 7 * octave;
    // The image check does not decide whether a local accidental changes the pitch.
    if (12 * (4 + octave) + semitone + SCALE[degree] !== 12 * Math.floor(position / 7) + SCALE[letter]) return null;
    return { pitch: degree + 1, octave };
  }

  function notesInTrack(measure, track) {
    return track === 0 ? measure.notes : measure.parts[track - 1].notes;
  }

  function tiedNotes(score) {
    const tied = new Set();
    for (let track = 0; track < SATB.length; track++) {
      const notes = score.measures.flatMap(measure => notesInTrack(measure, track));
      notes.forEach((note, index) => {
        if (note.tieToNext) {
          tied.add(note);
          tied.add(notes[index + 1]);
        }
      });
    }
    return tied;
  }

  window.verifyHarmonyPitches = function (score, canvas) {
    const key = /^([A-G])([#b♯♭]?)$/.exec(score.key.trim());
    if (!canvas || !key || score.incomplete || score.voiceLabels.join(",") !== SATB.join(",")
      || canvas.width < 600 || canvas.height < 500
      || score.measures.some((measure, index) => measure.number !== index + 1)) return null;

    const geometry = findEvidence(readInk(canvas), score.measures.length);
    if (!geometry) return null;
    const tonic = LETTERS.indexOf(key[1]);
    const semitone = SCALE[tonic] + (key[2] === "#" || key[2] === "♯" ? 1 : key[2] ? -1 : 0);
    const ties = tiedNotes(score);
    const edits = [];
    let checked = 0;
    let index = 0;
    for (const system of geometry) {
      const candidates = [[], []];
      for (const bar of system) {
        const measure = score.measures[index++];
        bar.forEach(({ columns, solidPairs }, staffIndex) => {
          const first = staffIndex * 2;
          const staffTop = staffIndex === 0 ? STAFF_TOP.treble : STAFF_TOP.bass;
          const tracks = [notesInTrack(measure, first), notesInTrack(measure, first + 1)];
          const onsets = tracks.map(soundingOnsets);
          const sharedGrid = onsets[0].length === onsets[1].length
            && onsets[0].every((event, i) => event.onset === onsets[1][i].onset);
          const solidGrid = sharedGrid && onsets.every((events, lane) => events.length === tracks[lane].length
            && events.every(({ note }) => !note.chord?.length)) && followsOnsets(solidPairs, onsets[0]);
          for (let lane = 0; lane < 2; lane++) {
            const events = onsets[lane];
            const voiceColumns = columns.filter(({ heads }) => heads[lane]);
            const matches = new Map(alignVoice(voiceColumns, events, lane).map(({ note, head }) => [note, head.step]));
            if (sharedGrid) {
              for (const { note, head } of alignVoice(columns, events, lane)) {
                if (!matches.has(note)) matches.set(note, head.step);
              }
            }
            if (solidGrid) {
              solidPairs.forEach(({ pair }, i) => {
                if (!pair) return;
                const { note } = events[i];
                const step = pair[lane].step;
                // Two independent readings that disagree are insufficient to edit.
                if (matches.has(note) && matches.get(note) !== step) matches.delete(note);
                else if (first + lane > 0) matches.set(note, step);
              });
            }
            for (const [note, step] of matches) {
              candidates[staffIndex].push({ note, position: staffTop + step });
            }
          }
        });
      }
      for (const staff of candidates) {
        // Anchor the assumed SATB clef to at least one matching position in this system.
        if (!staff.some(({ note, position }) => staffPosition(note, tonic) === position)) continue;
        for (const { note, position } of staff) {
          checked++;
          if (ties.has(note)) continue;
          const pitch = proposedPitch(note, position, tonic, semitone);
          if (pitch) edits.push({ note, pitch });
        }
      }
    }
    for (const { note, pitch } of edits) Object.assign(note, pitch);
    return { checked, corrected: edits.length };
  };
})();
