/**
 * DevLink Notification Sender
 * 
 * This script runs on Render.com (free tier) and checks Supabase for new notifications.
 * When it finds new notifications, it sends push notifications via Firebase Cloud Messaging.
 * 
 * SETUP INSTRUCTIONS:
 * 1. Create a Firebase project at https://console.firebase.google.com
 * 2. Enable Cloud Messaging in Firebase project settings
 * 3. Download service account JSON from Firebase Project Settings > Service Accounts
 * 4. Set the following environment variables in Render:
 *    - SUPABASE_URL: Your Supabase project URL
 *    - SUPABASE_KEY: Your Supabase service role key (not anon key)
 *    - FIREBASE_PROJECT_ID: Your Firebase project ID
 *    - FIREBASE_CLIENT_EMAIL: From Firebase service account
 *    - FIREBASE_PRIVATE_KEY: From Firebase service account (replace \n with actual newlines)
 * 
 * The script runs every 1 minute via Render's cron feature.
 */

// Required packages
const { createClient } = require('@supabase/supabase-js');
const admin = require('firebase-admin');

// Configuration from environment variables
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const FIREBASE_CLIENT_EMAIL = process.env.FIREBASE_CLIENT_EMAIL;
const FIREBASE_PRIVATE_KEY = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');

// Initialize Supabase
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    autoRefreshToken: false,
    persistSession: false
  }
});

// Initialize Firebase Admin
let firebaseInitialized = false;
try {
  if (FIREBASE_PROJECT_ID && FIREBASE_CLIENT_EMAIL && FIREBASE_PRIVATE_KEY) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: FIREBASE_PROJECT_ID,
        clientEmail: FIREBASE_CLIENT_EMAIL,
        privateKey: FIREBASE_PRIVATE_KEY
      })
    });
    firebaseInitialized = true;
    console.log('[INIT] Firebase initialized successfully');
  } else {
    console.log('[INIT] Firebase credentials not found - running in test mode');
  }
} catch (error) {
  console.error('[INIT] Firebase initialization error:', error.message);
}

/**
 * Send push notification via Firebase
 */
async function sendPushNotification(token, title, body, data = {}) {
  if (!firebaseInitialized) {
    console.log(`[TEST] Would send notification to ${token.substring(0, 20)}...: ${title} - ${body}`);
    return { success: true, test: true };
  }

  try {
    const message = {
      notification: {
        title: title,
        body: body
      },
      data: data,
      token: token
    };

    const response = await admin.messaging().send(message);
    console.log(`[FCM] Successfully sent notification: ${response}`);
    return { success: true };
  } catch (error) {
    console.error('[FCM] Error sending notification:', error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Main function - check for new notifications and send push
 */
async function processNotifications() {
  console.log(`\n[${new Date().toISOString()}] Starting notification check...`);
  
  try {
    // Get notifications that haven't been sent (created in last 5 minutes)
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    
    const { data: notifications, error } = await supabase
      .from('notifications')
      .select('id, recipient_id, title, message, type, created_at')
      .gte('created_at', fiveMinutesAgo)
      .eq('is_push_sent', false)
      .limit(50);

    if (error) {
      console.error('[ERROR] Failed to fetch notifications:', error.message);
      return;
    }

    if (!notifications || notifications.length === 0) {
      console.log('[INFO] No new notifications to process');
      return;
    }

    console.log(`[INFO] Found ${notifications.length} new notifications`);

    // Process each notification
    for (const notification of notifications) {
      // Get recipient's FCM token
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('id, fcm_token, display_name')
        .eq('id', notification.recipient_id)
        .single();

      if (profileError || !profile?.fcm_token) {
        console.log(`[SKIP] No FCM token for user ${notification.recipient_id}`);
        
        // Mark as sent anyway to avoid retry
        await supabase
          .from('notifications')
          .update({ is_push_sent: true })
          .eq('id', notification.id);
        continue;
      }

      // Send push notification
      const result = await sendPushNotification(
        profile.fcm_token,
        notification.title,
        notification.message,
        { notificationId: notification.id, type: notification.type || 'general' }
      );

      if (result.success) {
        // Mark as sent
        await supabase
          .from('notifications')
          .update({ is_push_sent: true })
          .eq('id', notification.id);
        
        console.log(`[SUCCESS] Notification ${notification.id} sent to ${profile.display_name || 'user'}`);
      } else {
        console.log(`[FAILED] Failed to send notification ${notification.id}: ${result.error}`);
      }
    }

    console.log('[COMPLETE] Notification processing finished');

  } catch (error) {
    console.error('[ERROR] Unexpected error:', error.message);
  }
}

// Add is_push_sent column if it doesn't exist
async function ensureColumnExists() {
  try {
    const { error } = await supabase.rpc('ensure_column_exists', {
      table_name: 'notifications',
      column_name: 'is_push_sent',
      column_type: 'boolean'
    });
    
    // If RPC doesn't exist, try direct alter
    if (error) {
      console.log('[INFO] Column check skipped - will be created manually if needed');
    }
  } catch (e) {
    console.log('[INFO] Column check skipped');
  }
}

// Run the function
(async () => {
  console.log('========================================');
  console.log('DevLink Notification Sender Started');
  console.log(`Time: ${new Date().toISOString()}`);
  console.log(`Firebase: ${firebaseInitialized ? 'Enabled' : 'Disabled (test mode)'}`);
  console.log('========================================');
  
  await processNotifications();
  
  console.log('[DONE] Exiting...');
  process.exit(0);
})();
