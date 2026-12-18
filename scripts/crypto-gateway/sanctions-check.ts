// Check of the official sanctions lists, run by hand on the machine that will run the payment service:
//   node --import tsx scripts/crypto-gateway/sanctions-check.ts [0x address]
// Downloads every list with the same code as the payment service and prints how many addresses it names, its publication date and whether
// the publisher answers "not modified" to a second request. With an address, says whether a list names it. Writes nothing.
import { CHAIN_SANCTIONS_LISTS } from '../../src/shared/chainGatewayAdmin';
import { fetchSanctionsList, SanctionsFault } from '../../server/chain-gateway/sanctions';

const address = process.argv[2]?.toLowerCase();
if (address !== undefined && !/^0x[0-9a-f]{40}$/.test(address)) { console.error('Expected one 0x address of 40 hex digits.'); process.exit(1); }
for (const id of CHAIN_SANCTIONS_LISTS) {
  try {
    const started = Date.now(), first = (await fetchSanctionsList(id, null))!, seconds = ((Date.now() - started) / 1000).toFixed(1);
    // OFAC closes the connection once the file is sent: a request right behind it would meet the closing connection.
    await new Promise(resolve => setTimeout(resolve, 3000));
    const again = first.etag ? await fetchSanctionsList(id, first.etag) : undefined;
    console.log(`${id}: ok, ${first.document.addresses.length} addresses in ${first.document.entries} entries, published ${first.document.published}, ${seconds} s, `
      + (again === null ? 'a repeated request is answered without the file' : 'a repeated request sends the whole file')
      + (address ? `; ${address} ${first.document.addresses.includes(address) ? 'IS LISTED' : 'is not listed'}` : ''));
  } catch (error) {
    console.error(`${id}: ${error instanceof SanctionsFault ? error.fault : 'failed'}`);
    process.exitCode = 1;
  }
}
