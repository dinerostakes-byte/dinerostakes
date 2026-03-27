const express  = require('express');
const router   = express.Router();
const supabase = require('../supabase');
const { encrypt, decrypt } = require('../encryption');
const authMiddleware = require('../middleware/auth');
const { createNotification } = require('../helpers'); 

router.get('/app-version', (req, res) => {
  res.json({
    success:        true,
    latest_version: '1.0.4',
    download_url:   'https://dinero-beta.vercel.app/DineroStakes.apk',
    update_message: 'A new version is available. Please download and install to continue using the app.'
  });
});


router.get('/user/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  if (!user_id) return res.json({ success: false, message: 'User ID required' });

  const { data, error } = await supabase
    .from('users').select('id, name, email, transaction_password').eq('id', user_id).single();
  if (error || !data) return res.json({ success: false, message: 'User not found' });
  res.json({ success: true, user: data });
});


router.get('/user-profile/:user_id', authMiddleware, async (req, res) => {

  const { user_id } = req.params;
  if (!user_id) return res.json({ success: false, message: 'User ID required' });

  const { data, error } = await supabase
    .from('users').select('id, name, email, referral_code, bonus_balance').eq('id', user_id).single();
  if (error || !data) return res.json({ success: false, message: 'User not found' });

  res.json({
    success:       true,
    referral_code: data.referral_code || '',
    bonus_balance: parseFloat(data.bonus_balance || 0),
  });
});



router.post('/redeem-bonus', authMiddleware, async (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.json({ success: false, message: 'user_id required' });

  // Get current bonus balance
  const { data: user } = await supabase
    .from('users').select('bonus_balance, balance').eq('id', user_id).single();
  if (!user) return res.json({ success: false, message: 'User not found' });

  const bonus = parseFloat(user.bonus_balance || 0);
  if (bonus < 10) return res.json({ success: false, message: 'Minimum 10 USDT bonus required to redeem' });

  // Add bonus to main balance + reset bonus to 0
  const newBalance = parseFloat((parseFloat(user.balance || 0) + bonus).toFixed(6));

  const { error: updateErr } = await supabase
    .from('users')
    .update({ bonus_balance: 0, balance: newBalance })
    .eq('id', user_id);

  if (updateErr) return res.json({ success: false, message: updateErr.message });

  // Save redemption record
  const { error: insertErr } = await supabase
    .from('bonus_redemptions')
    .insert([{ user_id, amount: bonus }]);

  if (insertErr) console.error('Redemption record error:', insertErr.message);

  // Create notification
  await createNotification(
    user_id, 'bonus_redeem', '🎁 Bonus Redeemed',
    `${bonus.toFixed(4)} USDT bonus has been added to your main balance.`
  );

  console.log(`✅ Bonus redeemed: ${bonus} USDT for user ${user_id}`);
  res.json({ success: true, message: 'Bonus redeemed successfully!', amount: bonus });
});

// Get redemption history
router.get('/bonus-redemptions/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  const { data, error } = await supabase
    .from('bonus_redemptions')
    .select('*')
    .eq('user_id', user_id)
    .order('redeemed_at', { ascending: false });

  if (error) return res.json({ success: false, message: error.message });
  res.json({ success: true, redemptions: data || [] });
});


router.get('/balances/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  if (!user_id) return res.json({ success: false, message: 'User ID required' });

  
  const { data: user, error } = await supabase
    .from('users').select('balance').eq('id', user_id).single();

  if (error || !user) return res.json({ success: false, message: 'User not found' });

  
  const { data: exchanges } = await supabase
    .from('exchanges').select('amount_to, to_currency')
    .eq('user_id', user_id).in('status', ['pending', 'completed']);

  const inrReceived = (exchanges || [])
    .filter(e => e.to_currency === 'INR')
    .reduce((sum, e) => sum + parseFloat(e.amount_to), 0);

  res.json({
    success:      true,
    usdt_balance: parseFloat(parseFloat(user.balance || 0).toFixed(4)),
    inr_balance:  parseFloat(inrReceived.toFixed(2)),
  });
});


router.get('/bonus/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  const { data, error } = await supabase
    .from('users').select('bonus_balance').eq('id', user_id).single();
  if (error || !data) return res.json({ success: false, bonus_balance: 0 });
  res.json({ success: true, bonus_balance: parseFloat(data.bonus_balance || 0) });
});

router.post('/save-push-token', authMiddleware, async (req, res) => {
  const { user_id, push_token } = req.body;
  if (!user_id || !push_token) {
    return res.json({ success: false, message: 'user_id and push_token required' });
  }
  const { error } = await supabase
    .from('users').update({ push_token }).eq('id', user_id);
  if (error) return res.json({ success: false, message: error.message });
  res.json({ success: true });
});


router.get('/orders/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  if (!user_id) return res.json({ success: false, message: 'User ID required' });

  const { data: deposits,    error: depErr  } = await supabase.from('deposits').select('*').eq('user_id', user_id).order('created_at', { ascending: false });
  let   { data: exchanges,   error: exErr   } = await supabase.from('exchanges').select('*').eq('user_id', user_id).order('created_at', { ascending: false });
  let   { data: withdrawals, error: withErr } = await supabase.from('withdrawals').select('*').eq('user_id', user_id).order('created_at', { ascending: false });

  // ✅ Fetch referral bonuses received
  const { data: referralBonuses, error: refErr } = await supabase
    .from('referrals')
    .select('id, user_id, bonus_amount, bonus_paid, created_at')
    .eq('referred_by', user_id)
    .gt('bonus_amount', 0)
    .order('created_at', { ascending: false });

  // ✅ Fetch referred user names
  let bonusWithNames = [];
  if (referralBonuses && referralBonuses.length > 0) {
    const memberIds = referralBonuses.map(r => r.user_id);
    const { data: memberUsers } = await supabase
      .from('users').select('id, name').in('id', memberIds);

    bonusWithNames = referralBonuses.map(r => {
      const member = (memberUsers || []).find(u => u.id === r.user_id);
      return {
        ...r,
        member_name: member?.name || 'Unknown',
      };
    });
  }

  if (withdrawals && Array.isArray(withdrawals)) {
    withdrawals = withdrawals.map(w => ({
      ...w,
      account_number: w.account_number ? decrypt(w.account_number) : '',
      account_name:   w.account_name   ? decrypt(w.account_name)   : '',
    }));
  }

  if (exchanges && Array.isArray(exchanges)) {
    exchanges = exchanges.map(e => ({
      ...e,
      account_number: e.account_number ? decrypt(e.account_number) : '',
      account_name:   e.account_name   ? decrypt(e.account_name)   : '',
    }));
  }

  if (depErr || exErr || withErr) return res.json({ success: false, message: 'Failed to fetch orders' });

  res.json({ success: true, deposits, exchanges, withdrawals, referral_bonuses: bonusWithNames });
});

router.post('/bank-card', authMiddleware, async (req, res) => {
  const { user_id, card_number, card_holder, bank_name, ifsc_code } = req.body;
  if (!user_id || !card_number || !card_holder || !bank_name) {
    return res.json({ success: false, message: 'All fields are required' });
  }

  try {
    const { data: existing } = await supabase
      .from('bank_cards').select('id, card_number').eq('user_id', user_id);

    if (existing && existing.length > 0) {
      for (const card of existing) {
        try {
          const decrypted = decrypt(card.card_number);
          if (decrypted === card_number.toString()) {
            return res.json({ success: false, message: 'This account number is already saved.' });
          }
        } catch (e) { /* skip decryption errors */ }
      }
    }

    const encryptedCardNumber = encrypt(card_number.toString());
    const encryptedCardHolder = encrypt(card_holder.toString());

    const { error } = await supabase
      .from('bank_cards')
      .insert([{ user_id, card_number: encryptedCardNumber, card_holder: encryptedCardHolder, bank_name, ifsc_code }]);

    if (error) return res.json({ success: false, message: error.message });
    res.json({ success: true, message: 'Bank card added successfully.' });
  } catch (err) {
    res.json({ success: false, message: err.message });
  }
});


router.get('/bank-cards/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  if (!user_id) return res.json({ success: false, message: 'User ID required' });

  const { data, error } = await supabase
    .from('bank_cards').select('*').eq('user_id', user_id).order('created_at', { ascending: false });

  if (error) return res.json({ success: false, message: error.message });
  if (!data || data.length === 0) return res.json({ success: true, cards: [] });

  const cards = data.map(card => {
    try {
      return {
        ...card,
        card_number: decrypt(card.card_number),
        card_holder: decrypt(card.card_holder),
      };
    } catch (e) {
      return { ...card, card_number: '', card_holder: '' };
    }
  });

  res.json({ success: true, cards });
});


router.get('/bank-card-by-id/:card_id', authMiddleware, async (req, res) => {
  const { card_id } = req.params;
  if (!card_id) return res.json({ success: false, message: 'Card ID required' });

  const { data, error } = await supabase.from('bank_cards').select('*').eq('id', card_id).single();
  if (error || !data) return res.json({ success: false, message: 'Card not found' });

  try {
    data.card_number = decrypt(data.card_number);
    data.card_holder = decrypt(data.card_holder);
  } catch (e) {
    return res.json({ success: false, message: 'Decryption failed' });
  }
  res.json({ success: true, data });
});


router.delete('/bank-card/:card_id', authMiddleware, async (req, res) => {
  const { card_id } = req.params;
  const { user_id } = req.body;

  if (!card_id) return res.json({ success: false, message: 'Card ID required' });

  const { data: card, error: fetchErr } = await supabase
    .from('bank_cards').select('id, user_id').eq('id', card_id).single();

  if (fetchErr || !card) return res.json({ success: false, message: 'Card not found' });
  if (user_id && card.user_id !== user_id) {
    return res.json({ success: false, message: 'Unauthorized' });
  }

  const { error } = await supabase.from('bank_cards').delete().eq('id', card_id);
  if (error) return res.json({ success: false, message: error.message });
  res.json({ success: true, message: 'Bank card deleted.' });
});


router.get('/bank-card/:user_id', authMiddleware, async (req, res) => {
  const { user_id } = req.params;
  if (!user_id) return res.json({ success: false, message: 'User ID required' });

  const { data, error } = await supabase
    .from('bank_cards').select('*').eq('user_id', user_id)
    .order('created_at', { ascending: false }).limit(1).single();

  if (error || !data) return res.json({ success: false, message: 'No bank card info found' });

  try {
    data.card_number = decrypt(data.card_number);
    data.card_holder = decrypt(data.card_holder);
  } catch (e) {
    return res.json({ success: false, message: 'Decryption failed' });
  }
  res.json({ success: true, data });
});

module.exports = router;