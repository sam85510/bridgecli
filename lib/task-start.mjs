// 每秒檢查一次，等人回答的時間另計，最多延長半小時。
const START_POLLS = 90;
const HUMAN_POLLS = 1800;

export function startupQuestion(provider, screen, setupQuestion, waitPattern) {
  const claude = provider === 'claude';
  const trust = /trust|信任/i.test(screen);
  const dismissible = claude && !trust && /Esc to close/i.test(screen);
  if (dismissible) return null;
  const setup = setupQuestion(screen);
  // Claude 接回對話會顯示舊訊息，避免把舊訊息內談到的條款當成新選單。
  if (setup && (!claude || (!trust && !/for shortcuts|bypass permissions|accept edits/i.test(screen)))) {
    return {state:setup, ask:true, setup:true};
  }
  if (trust) return {state:'在問要不要信任這個資料夾，按「看畫面」選', ask:true};
  if (waitPattern.test(screen.split('\n').slice(-16).join('\n'))) {
    return {state:'在問你一件事，按「看畫面」回答', ask:true};
  }
  return null;
}

// 探測與送出分開。第二次讀到登入或設定頁時，立即顯示，不送任何字。
export async function watchStartup({sleep, active, inspect, show, finish, timeout}) {
  let human = 0;
  for (let i = 0; i < START_POLLS + human; i++) {
    await sleep(1000);
    if (!active()) return;
    const result = await inspect(i);
    if (!active() || result?.done) return;
    if (result?.ready) {
      await finish(result);
      return;
    }
    if (result?.ask && human < HUMAN_POLLS) human++;
    if (result) show(result);
  }
  timeout();
}

export async function checkPrompt(read, ready, question, sleep) {
  const screen = await read();
  const ask = question(screen);
  if (ask || !ready(screen)) return ask;
  await sleep(800);
  const next = await read();
  return question(next) || (ready(next) ? {ready:true} : null);
}
