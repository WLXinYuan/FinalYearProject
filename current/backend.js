// Backend connection (Supabase): login, favourites and ratings.
// The publishable key is meant to be public. The database's row level security rules protect the data.
// NEVER put the secret / service_role key in this file.
(function(){
  "use strict";
  const URL_ = 'https://umzfosgsvqvpevlaiyxc.supabase.co';
  const KEY  = 'sb_publishable_EJjXz95kGpiXTebl6KAgcw_TP7GK5Ec';

  if(!window.supabase){ console.error('vendor/supabase.js did not load'); return; }
  const db = window.supabase.createClient(URL_, KEY);

  async function run(query){
    const { data, error } = await query;
    if(error) throw error;
    return data;
  }

  window.backend = {
    signUp:  (email, password) => run(db.auth.signUp({ email, password })),
    signIn:  (email, password) => run(db.auth.signInWithPassword({ email, password })),
    signOut: () => run(db.auth.signOut({ scope:'local' })),          // this device only
    // The callback must not call the database directly (Supabase can deadlock), so it is deferred.
    onUser:  cb => db.auth.onAuthStateChange((event, session) => setTimeout(() => cb(session ? session.user : null), 0)),

    getFavourites:   async () => (await run(db.from('favourites').select('frame_id').order('created_at'))).map(r => r.frame_id),
    addFavourite:    async id => {
      const { error } = await db.from('favourites').insert({ frame_id:id });
      if(error && error.code !== '23505') throw error;               // 23505 = already saved, which is fine
    },
    removeFavourite: id => run(db.from('favourites').delete().eq('frame_id', id)),

    // r = { id, score, comment, context, key, revision }
    // context = scan and ranking details (see ratingContext in script.js), or null if the person did not agree to share them.
    // A changed rating is added as a NEW row with the same rating_key and the next revision number; nothing is overwritten,
    // so visitors never need permission to edit the table. In the analysis, use only the highest revision of each rating_key.
    // Returns the names of any columns the database does not have yet (the rating itself is still saved).
    rate: async r => {
      const row = { frame_id:r.id, score:r.score, comment: r.comment || null, rating_key:r.key, revision:r.revision };
      if(r.context) row.context = r.context;
      const missing = [];
      for(;;){
        const { error } = await db.from('ratings').insert(row);
        if(!error) return missing;
        const col = error.code === 'PGRST204' && ['context', 'rating_key', 'revision'].find(c => c in row && error.message.includes("'"+c+"'"));
        // a change without its key and revision would look like a second, separate rating, so do not save it
        if(!col || (r.revision > 1 && col !== 'context')) throw error;
        delete row[col];
        missing.push(col);
      }
    }
  };
})();
