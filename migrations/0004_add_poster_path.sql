-- Add TMDB poster_path to titles for watchlist thumbnails
ALTER TABLE titles ADD COLUMN poster_path TEXT;
