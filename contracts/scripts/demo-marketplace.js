// Walks the buyer side of the marketplace end to end against a live chain:
// purchase -> hold -> settle -> accrue -> claim, plus a second purchase that
// accrues on top of the same locked split (PROTOCOL.md ss4-5).
//
// Prereq: a round's shares are already posted (scripts/post-shares.js).
// Usage: npx hardhat run scripts/demo-marketplace.js --network localhost
const hre = require("hardhat");
const { ethers } = hre;
const addresses = require("../deployments/localhost.json");

async function main() {
  const signers = await ethers.getSigners();
  const [operator, alice, bob, carol, buyer] = signers;
  const token = await ethers.getContractAt("TestToken", addresses.RewardToken, operator);
  const market = await ethers.getContractAt("ModelMarketplace", addresses.ModelMarketplace, operator);

  const price = ethers.parseEther("100");
  await (await token.transfer(buyer.address, price)).wait();
  await (await token.connect(buyer).approve(addresses.ModelMarketplace, price)).wait();

  console.log("buyer purchases access to round 1 for 100 TRT");
  await (await market.connect(buyer).purchaseAccess(1, price)).wait();

  const p = await market.purchases(1);
  console.log(`  purchase 1 state=${p.state} (0=HELD) releaseAt=${p.releaseAt}`);

  console.log("settling before the hold expires should fail:");
  try {
    await market.settlePurchase(1);
    console.log("  ERROR: it did not fail");
  } catch (e) {
    console.log(`  correctly refused: ${e.shortMessage ?? e.message}`);
  }

  console.log("advancing past the 2-day hold...");
  await hre.network.provider.send("evm_increaseTime", [2 * 24 * 3600 + 1]);
  await hre.network.provider.send("evm_mine");

  await (await market.settlePurchase(1)).wait();
  console.log("  settled, released into the ledger");

  for (const [name, who] of [["alice", alice], ["bob", bob], ["carol", carol]]) {
    const owed = await market.claimable(who.address);
    console.log(`  ${name} claimable: ${ethers.formatEther(owed)} TRT`);
  }

  console.log("bob claims:");
  const before = await token.balanceOf(bob.address);
  await (await market.connect(bob).claim()).wait();
  const after = await token.balanceOf(bob.address);
  console.log(`  bob received ${ethers.formatEther(after - before)} TRT (expected 50.10 for 5010 bps of 100)`);

  console.log("a second buyer purchase accrues on top of the same locked split:");
  await (await token.transfer(buyer.address, ethers.parseEther("50"))).wait();
  await (await token.connect(buyer).approve(addresses.ModelMarketplace, ethers.parseEther("50"))).wait();
  await (await market.connect(buyer).purchaseAccess(1, ethers.parseEther("50"))).wait();
  await hre.network.provider.send("evm_increaseTime", [2 * 24 * 3600 + 1]);
  await hre.network.provider.send("evm_mine");
  await (await market.settlePurchase(2)).wait();
  console.log(`  alice now claimable: ${ethers.formatEther(await market.claimable(alice.address))} TRT (27.07 + 13.535)`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
