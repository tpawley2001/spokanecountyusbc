// leagues.html page script (uses helpers from leagues.js)
(async function () {
  try {
    const dir = await fetchJson('leagues/directory.json');
    document.getElementById('league-directory').innerHTML = dir.centers.map(center => `
      <h3 style="color:var(--navy);margin-top:1.5rem;margin-bottom:0.25rem;">${escapeHtml(center.name)}</h3>
      <p class="section-meta" style="margin-bottom:0.5rem;">${escapeHtml(center.address)}</p>
      <div class="table-wrap">
        <table class="table-stack">
          <thead><tr><th>League</th><th>Day &amp; Time</th><th>Season</th><th>Type</th><th></th></tr></thead>
          <tbody>
            ${center.leagues.map(l => `
              <tr>
                <td>${escapeHtml(l.name)}</td>
                <td>${escapeHtml(l.day_time)}</td>
                <td>${escapeHtml(l.season)}</td>
                <td>${escapeHtml(l.type)}</td>
                <td>${l.results_slug
                  ? `<a href="leagues.html?league=${encodeURIComponent(l.results_slug)}#spotlight">Full results ↓</a>`
                  : `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">League Secretary ↗</a>`}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    `).join('');
  } catch (err) {
    document.getElementById('league-directory').innerHTML =
      `<p class="section-meta">Could not load league directory: ${escapeHtml(err.message)}</p>`;
  }
})();

(async function () {
  const slug = currentLeagueSlug();
  try {
    const [index, data] = await Promise.all([loadLeagueIndex(), loadLeagueData(slug)]);
    const { lane_assignments, teams, league } = data;

    // League picker
    document.getElementById('league-tabs').innerHTML = index.leagues.map(l =>
      `<a class="btn ${l.slug === slug ? 'btn-primary' : 'btn-outline-navy'}" href="leagues.html?league=${encodeURIComponent(l.slug)}#spotlight">${escapeHtml(l.name)}</a>`
    ).join(' ');

    document.getElementById('spotlight-title').textContent = league.name;
    document.getElementById('spotlight-meta').textContent =
      [league.center, league.day_time, league.lanes ? `Lanes ${league.lanes}` : null].filter(Boolean).join(' · ');

    const asOf = data.as_of && data.as_of.week
      ? ` · Standings through week ${data.as_of.week}${data.as_of.date ? ' (' + escapeHtml(data.as_of.date) + ')' : ''}` : '';
    // Mirrors the notice block at the top of the league's latest standing sheet
    const h = league.header;
    // Redacted copies of the original weekly sheets, newest first
    const sheets = league.recap_sheets || [];
    const sheetLinks = sheets.length ? `
      <p style="margin-top:0.5rem;">
        <a class="btn btn-outline-navy" href="${escapeHtml(sheets[0].url)}" target="_blank" rel="noopener">📄 Week ${sheets[0].week} recap sheet (PDF)</a>
        ${sheets.length > 1 ? `<span style="font-size:0.85rem;margin-left:0.5rem;">Earlier: ${sheets.slice(1).map(s =>
          `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener">Wk ${s.week}</a>`).join(' · ')}</span>` : ''}
      </p>` : '';
    const certs = h ? [h.usbc_certification ? `USBC Certification: ${escapeHtml(h.usbc_certification)}` : null,
                       h.lane_certification ? `Lane Certification: ${escapeHtml(h.lane_certification)}` : null].filter(Boolean) : [];
    document.getElementById('league-info').innerHTML = `
      <h4>League Info</h4>
      ${h && h.notes && h.notes.length ? h.notes.map(n => `
        ${n.title ? `<p style="color:var(--navy);font-weight:600;margin-bottom:0.25rem;">${escapeHtml(n.title)}</p>` : ''}
        ${n.lines && n.lines.length ? `<p>${n.lines.map(escapeHtml).join('<br>')}</p>` : ''}`).join('') + `
        <p style="font-size:0.8rem;margin-bottom:0.5rem;">From the week ${h.week} recap sheet${h.date ? ' (' + escapeHtml(h.date) + ')' : ''}</p>`
      : h && h.messages && h.messages.length ? `
        <p style="color:var(--navy);font-weight:600;">${h.messages.map(escapeHtml).join('<br>')}</p>
        <p style="font-size:0.8rem;margin-bottom:0.5rem;">From the week ${h.week} recap sheet${h.date ? ' (' + escapeHtml(h.date) + ')' : ''}</p>` : ''}
      ${certs.length ? `<p>${certs.join(' · ')}</p>` : ''}
      ${h && h.officers && h.officers.length ? `
        <ul>${h.officers.map(o => `<li><strong>${escapeHtml(o.role)}:</strong> ${escapeHtml(o.name)}</li>`).join('')}</ul>` : ''}
      <p style="margin-top:0.5rem;">${teams.length} teams${league.total_weeks ? ` · ${league.total_weeks}-week season` : ''}${league.scoring === 'scratch' ? ' · Scratch' : ''}${asOf}. Results come from the league's weekly ${escapeHtml(league.source || 'recap sheets')}.</p>
      ${sheetLinks}
    `;

    document.getElementById('lane-assignments-heading').textContent =
      `Lane Assignments — Week ${lane_assignments.week_num ?? '?'}${lane_assignments.date ? ' (' + lane_assignments.date + ')' : ''}`;
    document.getElementById('lane-assignments-body').innerHTML = (lane_assignments.lanes || [])
      .map(l => `<tr><td>${l.lane_number}</td><td><a href="${teamUrl(slug, l.team_id)}">${escapeHtml(l.team_name)}</a></td></tr>`)
      .join('') || '<tr><td colspan="2">Not posted yet.</td></tr>';

    const head = document.getElementById('standings-head');
    const body = document.getElementById('standings-body');
    if (data.standings && data.standings.length) {
      // Official standings from the recap sheet
      document.getElementById('standings-heading').textContent = `Team Standings — through Week ${data.as_of.week}`;
      head.innerHTML = '<tr><th>Place</th><th>Team</th><th>Won</th><th>Lost</th><th>% Won</th><th>Scratch Pins</th></tr>';
      body.innerHTML = data.standings.map(s => `
        <tr>
          <td>${s.place}</td>
          <td><a href="${teamUrl(slug, s.team_id)}"><strong>${escapeHtml(s.team_name)}</strong></a></td>
          <td>${formatPoints(s.points_won)}</td>
          <td>${formatPoints(s.points_lost)}</td>
          <td>${s.pct_won != null ? Number(s.pct_won).toFixed(1) : ''}</td>
          <td>${s.scratch_pins ?? ''}</td>
        </tr>`).join('');
    } else {
      const standings = teams.map(team => {
        const wk = latestWeekNum(team);
        const week = team.weeks[wk];
        return { team, wk, week, series: teamSeriesTotal(week) };
      }).sort((a, b) => (b.week.points_won - a.week.points_won) || (b.series - a.series));
      if (standings.length) {
        document.getElementById('standings-heading').textContent = `Team Standings — Week ${standings[0].wk} Results`;
      }
      head.innerHTML = '<tr><th>Team</th><th>Lane Bowled On</th><th>Points Won</th><th>Team Scratch Series</th></tr>';
      body.innerHTML = standings.map(({ team, week, series }) => `
        <tr>
          <td><a href="${teamUrl(slug, team.team_id)}"><strong>${escapeHtml(team.team_name)}</strong></a></td>
          <td>${week.lane_bowled_on ?? ''}</td>
          <td>${pointsBadge(week.points_won)}</td>
          <td>${series}</td>
        </tr>`).join('');
    }
  } catch (err) {
    document.getElementById('standings-body').innerHTML =
      `<tr><td colspan="6">Could not load league data: ${escapeHtml(err.message)}</td></tr>`;
  }
})();
