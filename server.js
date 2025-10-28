const express = require('express');
const cors = require('cors');
const { ethers } = require('ethers');

const app = express();
app.use(cors());
app.use(express.json());

// ================= CONFIG =================
const CONFIG = {
  FACILITATOR_URL: 'https://facilitator.b402.ai',
  RELAYER_CONTRACT: '0xE1C2830d5DDd6B49E9c46EbE03a98Cb44CD8eA5a',
  PAYMENT_TOKEN: '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d', // USD1 BSC
  SELLER_ADDRESS: '0x1Be31A94361a391bBaFB2a4CCd704F57dc04d4bb',
  NETWORK: 'bsc',
  TIMEOUT_SECONDS: 600,
  TOKENS_PER_USDT: 100, // 100 TEST402 per 0.01 USD1
  TEST402_ADDRESS: '0xE6710ffE33CeaAE0812ebF7080eDEb2Dc936B6fB',
  TEST402_DECIMALS: 18
};

// ================= SETUP WALLET =================
const SELLER_PRIVATE_KEY = process.env.SELLER_PRIVATE_KEY;
if (!SELLER_PRIVATE_KEY) {
  console.error('❌ SELLER_PRIVATE_KEY is required in environment variables');
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider('https://bsc-dataseed.binance.org/');
const sellerWallet = new ethers.Wallet(SELLER_PRIVATE_KEY, provider);

console.log('👛 Seller wallet address:', sellerWallet.address);
console.log('🎯 Expected seller address in CONFIG:', CONFIG.SELLER_ADDRESS);

// ✅ VERIFY SELLER ADDRESS MATCH
if (sellerWallet.address.toLowerCase() !== CONFIG.SELLER_ADDRESS.toLowerCase()) {
  console.error('🚨 CRITICAL: Seller wallet address does not match CONFIG!');
  console.error('Wallet:', sellerWallet.address);
  console.error('CONFIG:', CONFIG.SELLER_ADDRESS);
  console.error('Please update SELLER_PRIVATE_KEY in environment variables');
  process.exit(1);
}

// ================= TOKEN CONTRACT ABI =================
const TEST402_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)'
];

const USD1_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)'
];

// ================= HELPER FUNCTIONS =================
async function safeJson(res) {
  const text = await res.text();
  try {
    return { ok: true, data: JSON.parse(text), raw: text };
  } catch (e) {
    return { ok: false, data: null, raw: text, parseError: e.message };
  }
}

// ================= VALIDATION =================
function validateIncoming(reqBody) {
  if (!reqBody || typeof reqBody !== 'object') {
    return { ok: false, err: 'Missing body' };
  }

  const { authorization, signature } = reqBody;

  if (!authorization) {
    return { ok: false, err: 'Missing authorization' };
  }

  if (!signature || typeof signature !== 'string') {
    return { ok: false, err: 'Missing signature' };
  }

  // Required fields (EIP-712 style)
  const requiredFields = [
    'from',
    'to',
    'value',
    'validAfter',
    'validBefore',
    'nonce',
    'token'
  ];

  for (const f of requiredFields) {
    if (authorization[f] === undefined || authorization[f] === null) {
      return { ok: false, err: `authorization.${f} is required` };
    }
  }

  // Check token matches
  if (String(authorization.token).toLowerCase() !== CONFIG.PAYMENT_TOKEN.toLowerCase()) {
    return {
      ok: false,
      err: 'authorization.token does not match accepted PAYMENT_TOKEN'
    };
  }

  // value must be integer string
  if (typeof authorization.value !== 'string' || !/^\d+$/.test(authorization.value)) {
    return {
      ok: false,
      err: 'authorization.value must be a string integer in smallest unit'
    };
  }

  // validAfter / validBefore harus angka
  if (typeof authorization.validAfter !== 'number' || typeof authorization.validBefore !== 'number') {
    return {
      ok: false,
      err: 'authorization.validAfter / validBefore must be unix timestamps (number)'
    };
  }

  // nonce harus string hex 32 bytes
  if (typeof authorization.nonce !== 'string' || !authorization.nonce.startsWith('0x')) {
    return {
      ok: false,
      err: 'authorization.nonce must be a 0x-prefixed bytes32 string'
    };
  }

  return {
    ok: true,
    cleaned: { authorization, signature }
  };
}

// ================= TOKEN DISTRIBUTION =================
async function distributeTokens(toAddress, tokensAmount) {
  try {
    console.log('\n🎁 DISTRIBUTION DEBUG START =================');
    console.log('Recipient:', toAddress);
    console.log('Amount:', tokensAmount, 'TEST402');
    console.log('Seller Wallet:', sellerWallet.address);
    
    const tokenContract = new ethers.Contract(CONFIG.TEST402_ADDRESS, TEST402_ABI, sellerWallet);
    
    // 1. Check seller balance
    const sellerBalance = await tokenContract.balanceOf(sellerWallet.address);
    const sellerBalanceFormatted = ethers.formatUnits(sellerBalance, CONFIG.TEST402_DECIMALS);
    console.log('💰 Seller Balance:', sellerBalanceFormatted, 'TEST402');
    
    // 2. Check recipient balance before
    const recipientBalanceBefore = await tokenContract.balanceOf(toAddress);
    console.log('👤 Recipient Balance Before:', ethers.formatUnits(recipientBalanceBefore, CONFIG.TEST402_DECIMALS));
    
    // 3. Convert amount
    const tokensInWei = ethers.parseUnits(tokensAmount.toString(), CONFIG.TEST402_DECIMALS);
    console.log('🔢 Amount in wei:', tokensInWei.toString());
    
    // 4. Check if enough balance
    if (sellerBalance.lt(tokensInWei)) {
      throw new Error(`Insufficient TEST402 balance. Have ${sellerBalanceFormatted}, need ${tokensAmount}`);
    }
    
    console.log('🔄 Executing transfer...');
    
    // 5. Execute transfer
    const tx = await tokenContract.transfer(toAddress, tokensInWei);
    console.log('⏳ Tx Hash:', tx.hash);
    
    // 6. Wait for confirmation
    const receipt = await tx.wait(1);
    console.log('✅ Transfer confirmed in block:', receipt.blockNumber);
    
    // 7. Check recipient balance after
    const recipientBalanceAfter = await tokenContract.balanceOf(toAddress);
    console.log('👤 Recipient Balance After:', ethers.formatUnits(recipientBalanceAfter, CONFIG.TEST402_DECIMALS));
    
    console.log('🎁 DISTRIBUTION DEBUG END =================\n');
    
    return {
      success: true,
      transactionHash: receipt.transactionHash,
      tokensSent: tokensAmount,
      recipient: toAddress,
      blockNumber: receipt.blockNumber
    };
    
  } catch (error) {
    console.error('❌ Token distribution failed:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// ================= CHECK USD1 BALANCE =================
async function checkUSD1Balance(address) {
  try {
    const usd1Contract = new ethers.Contract(CONFIG.PAYMENT_TOKEN, USD1_ABI, provider);
    const balance = await usd1Contract.balanceOf(address);
    return ethers.formatUnits(balance, 18);
  } catch (error) {
    console.error('Error checking USD1 balance:', error);
    return '0';
  }
}

// ================= ROUTES =================
app.get('/health', async (req, res) => {
  const sellerUSD1Balance = await checkUSD1Balance(CONFIG.SELLER_ADDRESS);
  
  res.json({
    status: 'OK',
    network: CONFIG.NETWORK,
    acceptedAsset: CONFIG.PAYMENT_TOKEN,
    assetName: 'USD1',
    seller: CONFIG.SELLER_ADDRESS,
    token: CONFIG.TEST402_ADDRESS,
    sellerUSD1Balance: sellerUSD1Balance + ' USD1',
    rate: `${CONFIG.TOKENS_PER_USDT} TEST402 per 0.01 USD1`,
    note: 'B402 EIP-712 Backend with Auto Token Distribution - USD1'
  });
});

// Token info endpoint
app.get('/token-info', async (req, res) => {
  try {
    const tokenContract = new ethers.Contract(CONFIG.TEST402_ADDRESS, TEST402_ABI, provider);
    const sellerBalance = await tokenContract.balanceOf(sellerWallet.address);
    const sellerBalanceFormatted = ethers.formatUnits(sellerBalance, CONFIG.TEST402_DECIMALS);
    
    const sellerUSD1Balance = await checkUSD1Balance(sellerWallet.address);
    
    res.json({
      tokenAddress: CONFIG.TEST402_ADDRESS,
      tokenName: 'TEST402',
      decimals: CONFIG.TEST402_DECIMALS,
      sellerBalance: sellerBalanceFormatted,
      sellerAddress: sellerWallet.address,
      sellerUSD1Balance: sellerUSD1Balance,
      usd1Address: CONFIG.PAYMENT_TOKEN,
      configSellerAddress: CONFIG.SELLER_ADDRESS,
      match: sellerWallet.address.toLowerCase() === CONFIG.SELLER_ADDRESS.toLowerCase(),
      rate: `${CONFIG.TOKENS_PER_USDT} TEST402 per 0.01 USD1`
    });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to get token info',
      details: error.message
    });
  }
});

// Test transfer endpoint
app.post('/test-transfer', async (req, res) => {
  try {
    const { to, amount } = req.body;
    if (!to || !amount) {
      return res.status(400).json({ error: 'Missing to or amount' });
    }
    
    const result = await distributeTokens(to, amount);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Main payment endpoint
app.post('/accept-payment', async (req, res) => {
  console.log('\n💳 ============ PAYMENT PROCESS START ============');
  console.log('📥 Raw body:', JSON.stringify(req.body));

  // 1. Validate input
  const check = validateIncoming(req.body);
  if (!check.ok) {
    console.warn('❌ Invalid input:', check.err);
    return res.status(400).json({
      success: false,
      stage: 'input',
      error: check.err
    });
  }

  const { authorization, signature } = check.cleaned;

  // Log authorization details
  console.log('🔐 Authorization details:', {
    from: authorization.from,
    value: authorization.value,
    validAfter: authorization.validAfter,
    validBefore: authorization.validBefore,
    to: authorization.to,
    token: authorization.token
  });

  // 2. Build B402 payload
  const paymentPayload = {
    x402Version: 1,
    scheme: 'exact',
    network: CONFIG.NETWORK,
    token: CONFIG.PAYMENT_TOKEN,
    payload: {
      authorization: {
        from: authorization.from,
        to: authorization.to,
        value: authorization.value,
        validAfter: authorization.validAfter,
        validBefore: authorization.validBefore,
        nonce: authorization.nonce,
      },
      signature: signature
    }
  };

  const paymentRequirements = {
    scheme: 'exact',
    network: CONFIG.NETWORK,
    asset: CONFIG.PAYMENT_TOKEN,
    payTo: CONFIG.SELLER_ADDRESS, // ✅ CRITICAL: This should receive the USD1
    maxAmountRequired: authorization.value,
    maxTimeoutSeconds: CONFIG.TIMEOUT_SECONDS,
    relayerContract: CONFIG.RELAYER_CONTRACT
  };

  console.log('🔐 Sending to B402 Facilitator...');
  console.log('PaymentRequirements:', JSON.stringify(paymentRequirements, null, 2));

  // 3. Verify with B402
  let verifyRes, verifyParsed;
  try {
    verifyRes = await fetch(`${CONFIG.FACILITATOR_URL}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentPayload, paymentRequirements })
    });

    verifyParsed = await safeJson(verifyRes);
  } catch (networkErr) {
    console.error('🌐 Network error:', networkErr.message);
    return res.status(502).json({
      success: false,
      stage: 'verify-call',
      error: 'Cannot reach facilitator',
      details: networkErr.message
    });
  }

  console.log('📋 B402 Verify response:', verifyParsed.raw);

  if (!verifyRes.ok) {
    return res.status(400).json({
      success: false,
      stage: 'verify-http',
      error: `B402 HTTP ${verifyRes.status}`,
      details: verifyParsed.ok ? verifyParsed.data : verifyParsed.raw
    });
  }

  if (!verifyParsed.ok) {
    return res.status(400).json({
      success: false,
      stage: 'verify-parse',
      error: 'B402 returned invalid JSON',
      raw: verifyParsed.raw
    });
  }

  const verifyData = verifyParsed.data;

  if (!verifyData.isValid) {
    return res.status(402).json({
      success: false,
      stage: 'verify-logical',
      error: 'Payment not valid',
      reason: verifyData.invalidReason || 'unknown',
      details: verifyData
    });
  }

  console.log('✅ B402 Verification passed, proceeding to settle...');

  // 4. Settle payment
  let settleRes, settleParsed;
  try {
    settleRes = await fetch(`${CONFIG.FACILITATOR_URL}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentPayload, paymentRequirements })
    });

    settleParsed = await safeJson(settleRes);
  } catch (networkErr) {
    console.error('🌐 Settle network error:', networkErr.message);
    return res.status(502).json({
      success: false,
      stage: 'settle-call',
      error: 'Cannot reach facilitator for settlement',
      details: networkErr.message
    });
  }

  console.log('📦 B402 Settle response:', settleParsed.raw);

  if (!settleRes.ok) {
    return res.status(400).json({
      success: false,
      stage: 'settle-http',
      error: `B402 Settle HTTP ${settleRes.status}`,
      details: settleParsed.ok ? settleParsed.data : settleParsed.raw
    });
  }

  if (!settleParsed.ok) {
    return res.status(400).json({
      success: false,
      stage: 'settle-parse',
      error: 'B402 Settle returned invalid JSON',
      raw: settleParsed.raw
    });
  }

  const settleData = settleParsed.data;

  if (!settleData.success) {
    return res.status(400).json({
      success: false,
      stage: 'settle-logical',
      error: 'Settlement failed',
      reason: settleData.errorReason || 'unknown',
      details: settleData
    });
  }

  console.log('💰 B402 Settlement successful!');
  console.log('📝 Transaction Hash:', settleData.transaction);
  console.log('🔍 Check on BscScan: https://bscscan.com/tx/' + settleData.transaction);

  // 5. Calculate tokens
  let humanAmount;
  try {
    humanAmount = ethers.formatUnits(authorization.value, 18);
  } catch (e) {
    humanAmount = authorization.value;
  }

  const tokensIssued = Math.floor(parseFloat(humanAmount || '0') * CONFIG.TOKENS_PER_USDT);

  console.log('💰 Payment amount:', humanAmount, 'USD1');
  console.log('🎁 Tokens to distribute:', tokensIssued, 'TEST402');

  // 6. Check USD1 balance before distribution (for debugging)
  const usd1Before = await checkUSD1Balance(CONFIG.SELLER_ADDRESS);
  console.log('💰 Seller USD1 Balance Before:', usd1Before, 'USD1');

  // 7. Auto distribute tokens
  console.log('🚀 Starting auto token distribution...');
  const distributionResult = await distributeTokens(authorization.from, tokensIssued);

  // 8. Check USD1 balance after (for debugging)
  const usd1After = await checkUSD1Balance(CONFIG.SELLER_ADDRESS);
  console.log('💰 Seller USD1 Balance After:', usd1After, 'USD1');
  console.log('💰 USD1 Difference:', (parseFloat(usd1After) - parseFloat(usd1Before)), 'USD1');

  if (!distributionResult.success) {
    console.error('❌ Token distribution failed, but payment was successful');
    
    return res.json({
      success: true,
      message: 'USD1 payment successful, but token distribution failed',
      payment: {
        transaction: settleData.transaction,
        amountPaid: humanAmount + ' USD1',
        payer: authorization.from,
        bscscan: 'https://bscscan.com/tx/' + settleData.transaction
      },
      tokensEarned: tokensIssued + ' TEST402',
      tokenDistribution: {
        success: false,
        error: distributionResult.error,
        note: 'Please contact support for manual token distribution'
      },
      usd1Balance: {
        before: usd1Before + ' USD1',
        after: usd1After + ' USD1',
        received: (parseFloat(usd1After) - parseFloat(usd1Before)) + ' USD1'
      }
    });
  }

  // 9. SUCCESS - Both payment and token distribution
  console.log('🎉 PAYMENT & TOKEN DISTRIBUTION SUCCESSFUL!');
  console.log('============ PAYMENT PROCESS END ============\n');
  
  res.json({
    success: true,
    message: 'USD1 payment settled and tokens distributed automatically!',
    payment: {
      transaction: settleData.transaction,
      amountPaid: humanAmount + ' USD1',
      payer: authorization.from,
      bscscan: 'https://bscscan.com/tx/' + settleData.transaction
    },
    tokensEarned: tokensIssued + ' TEST402',
    tokenDistribution: {
      success: true,
      transactionHash: distributionResult.transactionHash,
      tokensSent: distributionResult.tokensSent + ' TEST402',
      recipient: distributionResult.recipient,
      blockNumber: distributionResult.blockNumber,
      bscscan: 'https://bscscan.com/tx/' + distributionResult.transactionHash
    },
    usd1Balance: {
      before: usd1Before + ' USD1',
      after: usd1After + ' USD1',
      received: (parseFloat(usd1After) - parseFloat(usd1Before)) + ' USD1'
    },
    note: 'Tokens distributed automatically to your wallet. Check your wallet balance!'
  });
});

// ================= ERROR HANDLING =================
app.use((error, req, res, next) => {
  console.error('🚨 Unhandled Error:', error);
  res.status(500).json({
    success: false,
    error: 'Internal server error',
    message: error.message
  });
});

// 404 Handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    error: 'Endpoint not found',
    availableEndpoints: [
      'GET /health', 
      'GET /token-info', 
      'POST /accept-payment',
      'POST /test-transfer'
    ]
  });
});

// ================= START SERVER =================
const PORT = process.env.PORT || 3001;
app.listen(PORT, '0.0.0.0', () => {
  console.log('\n🚀 B402 Payment Backend with Auto Token Distribution');
  console.log('📍 Port:', PORT);
  console.log('💰 Accepting USD1 on BSC via B402');
  console.log('🎁 Auto-distributing TEST402 tokens');
  console.log('🏦 Seller:', CONFIG.SELLER_ADDRESS);
  console.log('🪙 Token:', CONFIG.TEST402_ADDRESS);
  console.log('💵 Rate:', CONFIG.TOKENS_PER_USDT, 'TEST402 per 0.01 USD1');
  console.log('🌐 Environment:', process.env.NODE_ENV || 'production');
  console.log('👛 Seller Wallet:', sellerWallet.address);
  console.log('✅ Seller Address Match:', sellerWallet.address.toLowerCase() === CONFIG.SELLER_ADDRESS.toLowerCase());
  console.log('🔗 Health Check: http://localhost:' + PORT + '/health');
  console.log('🔗 Token Info: http://localhost:' + PORT + '/token-info');
});
