import { CLUB_OWNER, ownerReady } from './owner';
import '../mail/page.css';

const escape = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const owner = (value: string) => escape(value || '[заполнит владелец]');
const app = document.querySelector<HTMLElement>('#legal-app')!;
// The draft is visible only in development: a page without an owner must not pass for the club's rules.
const text = !ownerReady && import.meta.env.PROD ? '<h1>Страница готовится</h1>' : `
  <h1>Правила, приватность и контакты</h1>
  ${ownerReady ? '' : '<p class="page-draft">Черновик. Нужны данные владельца и проверка юриста.</p>'}
  <h2>Контакты</h2>
  <p>Клуб «Рояль» ведёт: ${owner(CLUB_OWNER.name)}.<br>Адрес: ${owner(CLUB_OWNER.address)}.<br>Почта: ${owner(CLUB_OWNER.email)}.</p>
  <h2>Возраст</h2>
  <p>Клуб только для тех, кому исполнилось 18 лет. Если в твоей стране для азартных игр установлен больший возраст, действует он.</p>
  <h2>Письма</h2>
  <p>Промокоды и новости мы присылаем, только если ты сам включил письма и подтвердил почту. Играть можно и без них.</p>
  <p>Отписаться можно в любой момент: по ссылке в каждом письме или в настройках игрока. После этого рекламные письма не приходят.</p>
  <h2>Какие данные мы храним</h2>
  <ul>
    <li>почту, игровое имя и персонажа;</li>
    <li>пароль в виде необратимого отпечатка: сам пароль мы не видим;</li>
    <li>твой ответ, что тебе есть 18 лет, и его дату;</li>
    <li>историю игр, баланса, платежей и наград;</li>
    <li>согласие на письма, его подтверждение и отписку с датами.</li>
  </ul>
  <p>Почта нужна для входа, а при твоём согласии и для писем клуба.</p>
  <h2>Как узнать или удалить свои данные</h2>
  <p>Напиши на ${owner(CLUB_OWNER.email)} с почты своего аккаунта.</p>`;
app.innerHTML = `<a class="page-brand" href="/">♛ РОЯЛЬ</a><section class="page-card">${text}</section>`;
