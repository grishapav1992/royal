import {CAT_HOME} from '../shared/catHome';
import {hallWidth} from '../shared/clubGeometry';
import {SECURITY_DOOR} from '../shared/securityRoom';

// One raised row keeps every frame aligned with the cat's window and perch.
export const HALL_WINDOWS = {top:CAT_HOME.window.y-59,width:200,height:128,spacing:300} as const;
export const HALL_WINDOW_XS = Array.from({length:14},(_,i)=>CAT_HOME.window.x+(i-4)*HALL_WINDOWS.spacing);
/** Windows inside a hall's own walls; the card floor is narrower than the shared world. The guard room door takes one bay. */
export const hallWindowXs = (hall: string) => HALL_WINDOW_XS.filter(x => x + HALL_WINDOWS.width / 2 < hallWidth(hall) - 60 && !(hall === SECURITY_DOOR.hall && x === SECURITY_DOOR.x));
export const HALL_WINDOW_DIVIDERS = Array.from({length:HALL_WINDOW_XS.length+1},(_,i)=>HALL_WINDOW_XS[0]-HALL_WINDOWS.spacing/2+i*HALL_WINDOWS.spacing);
