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

    rate: (id, score, comment) => run(db.from('ratings').insert({ frame_id:id, score, comment: comment || null }))
  };
})();
