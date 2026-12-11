// Local dev deploy: ModelRegistry + DisputeGame + ContributorRegistry +
// TestToken + MerkleDistributor + ModelMarketplace, writing addresses + ABIs
// the frontend reads.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers, network } = hre;

async function main() {
  const [operator] = await ethers.getSigners();

  const modelRegistry = await (await ethers.getContractFactory("ModelRegistry")).deploy(operator.address);
  const contributorRegistry = await (
    await ethers.getContractFactory("ContributorRegistry")
  ).deploy(operator.address);
  const disputeGame = await (
    await ethers.getContractFactory("DisputeGame")
  ).deploy(
    await modelRegistry.getAddress(),
    await contributorRegistry.getAddress(),
    operator.address // the treasury, locally
  );
  const rewardToken = await (await ethers.getContractFactory("TestToken")).deploy(ethers.parseEther("1000000"));
  const merkleDistributor = await (
    await ethers.getContractFactory("MerkleDistributor")
  ).deploy(await rewardToken.getAddress(), operator.address);
  const modelMarketplace = await (
    await ethers.getContractFactory("ModelMarketplace")
  ).deploy(
    await rewardToken.getAddress(),
    await disputeGame.getAddress(),
    await modelRegistry.getAddress(),
    await contributorRegistry.getAddress(),
    operator.address
  );

  const addresses = {
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    operator: operator.address,
    ModelRegistry: await modelRegistry.getAddress(),
    DisputeGame: await disputeGame.getAddress(),
    ContributorRegistry: await contributorRegistry.getAddress(),
    RewardToken: await rewardToken.getAddress(),
    MerkleDistributor: await merkleDistributor.getAddress(),
    ModelMarketplace: await modelMarketplace.getAddress(),
  };

  const outDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${network.name}.json`), JSON.stringify(addresses, null, 2));

  // Also drop a copy the frontend imports directly, plus the ABIs it needs.
  const frontendDir = path.join(__dirname, "..", "..", "frontend", "src", "contracts");
  fs.mkdirSync(frontendDir, { recursive: true });
  fs.writeFileSync(path.join(frontendDir, "addresses.json"), JSON.stringify(addresses, null, 2));

  const abiNames = [
    "ModelRegistry",
    "DisputeGame",
    "ContributorRegistry",
    "MerkleDistributor",
    "ModelMarketplace",
    "TestToken",
  ];
  for (const name of abiNames) {
    const artifact = await hre.artifacts.readArtifact(name);
    fs.writeFileSync(path.join(frontendDir, `${name}.abi.json`), JSON.stringify(artifact.abi, null, 2));
  }

  console.log(JSON.stringify(addresses, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
