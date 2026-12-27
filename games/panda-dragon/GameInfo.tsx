import { useId, useRef, type ReactNode } from 'react';
import { language, t, tr } from '../../src/i18n/index';
import { DRAGON_PATH_PAYS, DRAGON_PATH_POINT_SCALE } from '../../src/shared/dragonPathMath';
import { formatCents, type SlotRound } from '../../templates/slot-primitive/src/index.ts';
import { paylineCells } from '../../templates/slot-primitive/src/paylines.ts';
import { PANDA_LAYOUT, SYMBOLS } from './layout';
import { symbolImages } from './assets';
import { Icon } from './Icons';
import { pandaMultiplier } from './roundStory';
import type { PandaView } from './PandaView';

const say = (ru: string, en: string) => language === 'en' ? en : ru;

interface GamePanelProps {
  title: string;
  icon: 'info' | 'history';
  disabled?: boolean;
  children: ReactNode;
}

function GamePanel({ title, icon, disabled, children }: GamePanelProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  function open() { dialog.current?.showModal(); }
  return <>
    <button type="button" className="panda-icon-btn" aria-label={title} title={title} disabled={disabled} onClick={open}>
      <Icon name={icon} />
    </button>
    <dialog className="panda-info" ref={dialog} aria-labelledby={heading}>
      <form method="dialog"><button className="panda-info-close" autoFocus>{t('Закрыть')}</button></form>
      <h2 id={heading}>{title}</h2>
      {children}
    </dialog>
  </>;
}

export function GameInfo({ disabled }: { disabled: boolean }) {
  return <GamePanel title={t('Об игре')} icon="info" disabled={disabled}>
    <ul className="short-rules">
      <li>{say('Три одинаковых символа слева на линии дают выигрыш.', 'Land 3 matching symbols on a line from the left to win.')}</li>
      <li>{say('Пять одинаковых в столбце тоже платят.', '5 matching symbols in a column also win.')}</li>
      <li>{say('3 свитка дают бесплатное вращение, выигрыш в нём умножается на 3.', '3 scrolls award a free spin, and its win is multiplied by 3.')}</li>
    </ul>
    <details>
      <summary>{t('Таблица выплат')}</summary>
      <p>{say('Выплаты умножаются на ставку. В столбце замена символа не работает.', 'Paytable values are multiplied by your stake. Substitutes do not work in columns.')}</p>
      <table className="panda-paytable">
        <thead><tr><th scope="col">{t('Символ')}</th><th scope="col">3</th><th scope="col">4</th><th scope="col">5</th></tr></thead>
        <tbody>{SYMBOLS.map(symbol => <tr key={symbol.key}>
          <th scope="row"><div>
            <span className="panda-info-sym"><img loading="lazy" src={symbolImages[symbol.id]} alt="" /></span>
            <span>{t(symbol.name)}<small>{t(symbol.role)}</small></span>
          </div></th>
          {[0, 1, 2].map(index => {
            const points = DRAGON_PATH_PAYS[symbol.id]?.[index];
            return <td key={index}>{points === undefined ? '–' : `×${(points / DRAGON_PATH_POINT_SCALE).toFixed(2)}`}</td>;
          })}
        </tr>)}</tbody>
      </table>
    </details>
    <details>
      <summary>{t('Линии выплат')}</summary>
      <ol className="panda-paylines">{PANDA_LAYOUT.paylines.map((path, index) => {
        const cells = paylineCells(PANDA_LAYOUT.columns, path);
        return <li key={index} aria-label={tr`Линия ${index + 1}`}>
          <span aria-hidden="true">{index + 1}</span>
          <div aria-hidden="true">{Array.from({ length: PANDA_LAYOUT.columns * PANDA_LAYOUT.rows }, (_, cell) => (
            <i key={cell} data-path={cells.includes(cell) || undefined} />
          ))}</div>
        </li>;
      })}</ol>
    </details>
    <details>
      <summary>{say('Подробнее', 'More')}</summary>
      <p>{say('Пояс мастера растёт с каждым сыгранным раундом и меняет его облик. На выигрыш не влияют ни пояс, ни талисман раунда.', 'The belt of the master grows with every round played and changes his look. Neither the belt nor the talisman of the round affects the win.')}</p>
      <p>{say('Ставка от 0,10 USDT оплачивает весь раунд. Пропала связь? Раунд сохранится.', 'One stake, from 0.10 USDT, covers the whole round. Lost connection? Your round is saved.')}</p>
    </details>
  </GamePanel>;
}

interface RoundDetailsProps {
  round: SlotRound<PandaView> | null;
  disabled: boolean;
}

export function RoundDetails({ round, disabled }: RoundDetailsProps) {
  const multiplier = round ? pandaMultiplier(round.spentCents, round.returnedCents) : 0;
  return <GamePanel title={t('Текущий раунд')} icon="history" disabled={disabled}>
    {round ? <>
      <p>{t(round.state === 'active' ? 'Бонус не завершён' : 'Раунд завершён')}</p>
      <dl className="panda-round-totals">
        <dt>{t('Ставка за раунд')}</dt><dd>{formatCents(round.spentCents)}</dd>
        <dt>{t('Возврат')}</dt><dd>{round.state === 'settled' ? formatCents(round.returnedCents) : '–'}</dd>
        {round.state === 'settled' && multiplier > 0
          ? <><dt>{t('Множитель')}</dt><dd>×{multiplier.toFixed(2)}</dd></>
          : null}
      </dl>
      {round.view.features?.length ? <ul>{round.view.features.map((feature, index) => <li key={index}>{t(feature)}</li>)}</ul> : null}
    </> : <p>{t('Нет подтверждённого раунда.')}</p>}
  </GamePanel>;
}
