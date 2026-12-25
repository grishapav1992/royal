/** The entry page asks for the rewards window before the club, which owns that window, has loaded. */
let wanted = false;
export const requestRewards = () => { wanted = true; };
export const rewardsRequested = () => wanted;
export const clearRewardsRequest = () => { wanted = false; };
